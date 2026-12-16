using System.Globalization;
using System.Text;
using System.Text.RegularExpressions;

namespace Overlay.Core;

// Section selection is presentation-only. Apply account rules to the original
// message and keep that message for retention, delivery, and later switches.
public static class BotMessageZone
{
    private const string Modes = "SS|FF|SF|FS|现现|期期|现期|期现";
    internal const string SpotSpread = @"(?:\s*·\s*当前盘口差\s*[+−-]?\d+(?:\.\d+)?\s*%)?";
    private static Regex Pattern(string pattern) => new(pattern, RegexOptions.IgnoreCase | RegexOptions.CultureInvariant,
        TimeSpan.FromMilliseconds(100));
    private static readonly Regex ModeField = Pattern("^(" + Modes + @")(?=$|\s)");
    private static readonly Regex RankFirst = Pattern(@"^R\d+(?:\+|\s|$)");
    internal static readonly Regex Cluster = Pattern(@"^(?:🚨\s*)*强信号(?:聚集)?\s*[|·]");
    internal static readonly Regex PinRoute = Pattern(@"^R\d+\+?" + SpotSpread + @"\s*[|·]\s*(" + Modes + @")\s*[|·]");
    internal static readonly Regex NumberedRoute = Pattern(@"^\d+[.、)]\s*\[P\d+\+?\]\s*\[([^\]]+)\]");
    internal static readonly Regex Notice = Pattern(@"^(?:⚠\uFE0F?|(?:警告|警示|注意|风险提示|提醒)\s*[:：])");
    internal static readonly Regex Count = Pattern(@"\d+\s*组");
    private static readonly Regex Active = Pattern(@"\bACTIVE\s+((?:\d+\s*[dhms]\s*)+)$");
    private static readonly Regex DurationUnit = Pattern(@"(\d+)\s*([dhms])");

    private readonly record struct Age(double Seconds, int Precision);
    private static Age? ActiveAge(string? line)
    {
        var active = Active.Match(line ?? "");
        if (!active.Success) return null;
        double seconds = 0;
        var precision = 1;
        foreach (Match part in DurationUnit.Matches(active.Groups[1].Value))
        {
            precision = part.Groups[2].Value.ToLowerInvariant() switch { "d" => 86400, "h" => 3600, "m" => 60, _ => 1 };
            seconds += double.Parse(part.Groups[1].Value, CultureInfo.InvariantCulture) * precision;
        }
        return new(seconds, precision);
    }

    // Mixed cluster snapshots contain retained routes from both sections.
    // Compare each coin against its own last observation, even if another
    // coin was pinned in between. Always observe before applying mute rules.
    public sealed class SoundTracker
    {
        private sealed record Route(bool Spot, string Rank, Age? Age);
        private sealed record Seen(string Id, DateTimeOffset Time, Dictionary<(string,string,string), Route> Routes, HashSet<(string,string,string)> Changed);
        private readonly Dictionary<(string,string), Seen> coins = [];

        public bool Observe(IncomingMessage message, bool ssZone, BotDisplayFilters? filters = null)
        {
            var title = Clean(message.Card?.Title ?? "");
            var body = message.Card?.Body ?? message.Text;
            if (title.Length == 0 || title == "机器人消息")
                title = Clean(body.Split('\n', 2)[0]);
            if (!Cluster.IsMatch(title)) return Project(message, ssZone, filters) is not null;
            var key = (message.SourceId, title.Split(['|','·'], StringSplitOptions.TrimEntries)[1]);
            coins.TryGetValue(key, out var previous);
            bool Audible(Seen observation) => observation.Changed.Any(route =>
            {
                var row = observation.Routes[route];
                return row.Spot == ssZone && (filters is null ||
                    filters.MatchesRoute(key.Item2,route.Item1,row.Rank,route.Item2,route.Item3));
            });
            if (previous?.Id == message.Id) return Audible(previous);
            if (previous is not null && message.SentAt < previous.Time) return false;
            var lines = body.ReplaceLineEndings("\n").Split('\n').Select(Clean).Where(line=>line.Length>0).ToArray();
            var routes = new Dictionary<(string,string,string), Route>();
            var modes = new HashSet<bool>();
            for (var i = 0; i < lines.Length; i++)
            {
                var signal = PinRoute.Match(lines[i]);
                if (!signal.Success) continue;
                var mode = signal.Groups[1].Value.ToUpperInvariant() switch
                { "现现"=>"SS", "期期"=>"FF", "现期"=>"SF", "期现"=>"FS", var canonical=>canonical };
                modes.Add(IsSpot(mode));
                var legs = BotDisplayFilters.PinDirection(lines[i][signal.Length..].Trim());
                if (!legs.Success) continue;
                var rank = Regex.Match(signal.Value, @"^R\d+\+?", RegexOptions.IgnoreCase).Value.ToUpperInvariant();
                routes[(mode, BotDisplayFilters.Venue(legs.Groups[1].Value), BotDisplayFilters.Venue(legs.Groups[2].Value))] =
                    new(IsSpot(mode), rank, ActiveAge(i + 1 < lines.Length ? lines[i+1] : null));
            }
            if (key.Item2.Length == 0 || routes.Count == 0) return false;
            var mixed = modes.Count > 1;
            var changed = new HashSet<(string,string,string)>();
            foreach (var (route, row) in routes)
            {
                if (previous is null)
                {
                    if (!mixed || row.Age is {Seconds: <= 5}) changed.Add(route);
                    continue;
                }
                if (!previous.Routes.TryGetValue(route, out var old) || old.Rank != row.Rank ||
                    old.Age is { } before && row.Age is { } after &&
                    after.Seconds + after.Precision + 5 < before.Seconds + (message.SentAt - previous.Time).TotalSeconds)
                    changed.Add(route);
            }
            var current = new Seen(message.Id, message.SentAt, routes, changed);
            coins[key] = current;
            if (coins.Count > 200) coins.Remove(coins.MinBy(pair=>pair.Value.Time).Key);
            return Audible(current);
        }
    }

    internal static string Clean(string text)
    {
        try { text = text.Normalize(NormalizationForm.FormKC); }
        catch (ArgumentException)
        {
            // An incoming card may have been truncated in the middle of a surrogate pair.
            text = string.Concat(text.EnumerateRunes().Select(rune => rune.ToString())).Normalize(NormalizationForm.FormKC);
        }
        return text.Replace("**", "").Replace("`", "").Trim();
    }

    private static bool IsSpot(string? mode) =>
        string.Equals(mode, "SS", StringComparison.OrdinalIgnoreCase) || mode == "现现";

    private static string? HeadlineMode(string title)
    {
        var fields = title.Split(['|', '·'], StringSplitOptions.TrimEntries);
        var index = RankFirst.IsMatch(fields[0]) ? 2 : 1;
        if (fields.Length <= index) return null;
        var match = ModeField.Match(fields[index]);
        return match.Success ? match.Groups[1].Value : null;
    }

    // A generic "查看组合" URL has no mode and belongs to both slices.
    private static bool ShowLink(CardLink link, bool ssZone)
    {
        if (!Uri.TryCreate(link.Url, UriKind.Absolute, out var uri)) return true;
        var query = System.Web.HttpUtility.ParseQueryString(uri.Query);
        var mode = query["combo"]?.Split('.')[0];
        if (string.IsNullOrEmpty(mode)) mode = query["mode"];
        if (string.IsNullOrEmpty(mode)) mode = query["tab"];
        return mode?.ToUpperInvariant() switch
        {
            "SS" => ssZone,
            "FF" or "FS" or "SF" => !ssZone,
            _ => true
        };
    }

    public static IncomingMessage? Project(IncomingMessage? message, bool ssZone, BotDisplayFilters? filters)
    {
        var projected = Project(message, ssZone);
        return filters is {Active:true} ? filters.Apply(projected) : projected;
    }

    public static IncomingMessage? Project(IncomingMessage? message, bool ssZone)
    {
        if (message is null) return null;
        var card = message.Card;
        var title = card?.Title ?? "";
        var content = card?.Body ?? message.Text;
        var lines = content.ReplaceLineEndings("\n").Split('\n');
        var first = Clean(lines.FirstOrDefault(line => !string.IsNullOrWhiteSpace(line)) ?? "");
        var heading = Clean(title);
        if (heading.Length == 0 || heading == "机器人消息") heading = first;
        var cluster = Cluster.IsMatch(heading);
        if (!cluster && HeadlineMode(heading) is { } mode)
            return IsSpot(mode) == ssZone ? message : null;

        var pattern = cluster ? PinRoute : NumberedRoute;
        var groups = new List<(int Start, bool Spot)>();
        for (var index = 0; index < lines.Length; index++)
        {
            var match = pattern.Match(Clean(lines[index]));
            if (match.Success) groups.Add((index, IsSpot(match.Groups[1].Value)));
        }
        if (groups.Count == 0)
            return (!cluster && IsSpot(HeadlineMode(first))) == ssZone ? message : null;
        var selected = groups.Count(group => group.Spot == ssZone);
        if (selected == 0) return null;
        if (selected == groups.Count) return message;

        // Group summaries before the first route describe the unsplit message.
        // Maintenance notices after the last strong-signal route are shared.
        var footer = cluster
            ? Array.FindIndex(lines, groups[^1].Start + 1, line => Notice.IsMatch(Clean(line))) : -1;
        var groupEnd = footer < 0 ? lines.Length : footer;
        var visible = new List<string>();
        for (var i = 0; i < groups.Count; i++)
        {
            if (groups[i].Spot != ssZone) continue;
            var end = i + 1 < groups.Count ? groups[i + 1].Start : groupEnd;
            visible.AddRange(lines[groups[i].Start..end]);
        }
        visible.AddRange(lines[groupEnd..]);
        var body = string.Join('\n', visible).TrimEnd();
        var count = selected.ToString(CultureInfo.InvariantCulture) + "组";
        var resultTitle = cluster ? Count.Replace(Cluster.IsMatch(Clean(title)) ? title : heading, count, 1)
                                  : "DEX 套利｜" + count;
        var result = card is null ? new MessageCard(resultTitle, body, [])
            : card with { Title = resultTitle, Body = body, Buttons = card.Buttons.Where(link => ShowLink(link, ssZone)).ToArray() };
        return message with { Text = resultTitle + "\n" + body, Card = result };
    }
}
