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
    private static readonly Regex Cluster = Pattern(@"^(?:🚨\s*)*强信号(?:聚集)?\s*[|·]");
    private static readonly Regex PinRoute = Pattern(@"^R\d+\+?" + SpotSpread + @"\s*[|·]\s*(" + Modes + @")\s*[|·]");
    private static readonly Regex NumberedRoute = Pattern(@"^\d+[.、)]\s*\[P\d+\+?\]\s*\[([^\]]+)\]");
    private static readonly Regex Notice = Pattern(@"^(?:⚠\uFE0F?|(?:警告|警示|注意|风险提示|提醒)\s*[:：])");
    private static readonly Regex Count = Pattern(@"\d+\s*组");

    private static string Clean(string text)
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
