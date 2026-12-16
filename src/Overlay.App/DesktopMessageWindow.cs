using System.Buffers.Binary;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Overlay.Core;

namespace Overlay.App;

// One instance per bound CloudMessageSource, never shared across push codes.
// A sparse action map only describes rows that the server actually checked.
// The 30-row transport is smaller than the 100-row WPF reading session.
internal sealed class DesktopMessageWindow
{
    private const int Limit = 100;
    private sealed record Entry(string Proof, long Revision, string Action);
    private readonly Dictionary<string, Entry> rows = new(StringComparer.Ordinal);
    private readonly Queue<string> order = new();

    internal static string Proof(JsonElement message)
    {
        using var hash = IncrementalHash.CreateHash(HashAlgorithmName.SHA256);
        Span<byte> size = stackalloc byte[4];
        foreach (var field in new[] { "id", "groupId", "sentAt", "title", "body" })
        {
            var bytes = Encoding.UTF8.GetBytes(message.GetProperty(field).GetString() ?? throw new JsonException());
            BinaryPrimitives.WriteInt32BigEndian(size, bytes.Length);
            hash.AppendData(size);
            hash.AppendData(bytes);
        }
        return Convert.ToHexStringLower(hash.GetHashAndReset());
    }

    internal void Apply(DesktopRuleDecisions rules, JsonElement policy, JsonElement messages,
                        IReadOnlyList<IncomingMessage> normal)
    {
        HashSet<string>? coverage = null;
        if (policy.TryGetProperty("messageWindow", out var proofs))
        {
            if (proofs.ValueKind != JsonValueKind.Array || proofs.GetArrayLength() > Limit)
                throw new JsonException("Invalid history window");
            coverage = new(StringComparer.Ordinal);
            foreach (var value in proofs.EnumerateArray())
            {
                var tag = value.GetString();
                if (tag is not { Length: 64 } || !tag.All(Uri.IsHexDigit) || !coverage.Add(tag))
                    throw new JsonException("Invalid history proof");
            }
        }
        var current = new Dictionary<string, string>(StringComparer.Ordinal);
        foreach (var message in messages.EnumerateArray())
        {
            var id = message.GetProperty("id").GetString() ?? throw new JsonException();
            if (!current.TryAdd(id, Proof(message))) throw new JsonException("Duplicate message");
        }
        foreach (var message in normal.OrderBy(m => m.SentAt))
        {
            if (rows.ContainsKey(message.Id)) continue;
            rows.Add(message.Id, new(current[message.Id], rules.Revision, "hide"));
            order.Enqueue(message.Id);
            if (order.Count > Limit) rows.Remove(order.Dequeue());
        }

        var reviewed = new Dictionary<string, string>(StringComparer.Ordinal);
        foreach (var id in order)
        {
            var entry = rows[id];
            var here = current.TryGetValue(id, out var tag);
            var action = rules.ActionFor(id);
            // Never let a source edit authorize the previous text under the
            // same ID. Missing checks in a new revision are not permission.
            if (here && tag != entry.Proof) action = "hide";
            else if (coverage is not null)
                action = coverage.Contains(entry.Proof) ? action ?? "allow" : "hide";
            else if (here) action ??= "allow"; // pre-window servers
            else if (entry.Revision != rules.Revision || entry.Action == "hide") action = "hide";
            else action ??= entry.Action;
            rows[id] = entry with { Action = action, Revision = rules.Revision };
            reviewed[id] = action;
        }
        rules.SetOrdinaryWindow(reviewed, coverage?.Count);
    }
}
