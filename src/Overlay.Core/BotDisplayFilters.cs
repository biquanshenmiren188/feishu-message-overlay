using System.Globalization;
using System.Text;
using System.Text.RegularExpressions;

namespace Overlay.Core;

// Display-only projection. The signed hide / mute decisions always refer to the
// original ID. Never discard an original when a user changes the filter.
public sealed record BotDisplayFilters
{
    public string Symbol { get; init; } = "";
    public long? MinRank { get; init; }
    public string[] Strategies { get; init; } = [];
    public string[] BuyExchanges { get; init; } = [];
    public string[] SellExchanges { get; init; } = [];
    public static readonly string[] Modes = ["SF","FS","FF","SS"];
    public static readonly string[] Venues = ["BINANCE","BYBIT","BITGET","GATE","OKX","ASTER","HYPERLIQUID"];
    public static BotDisplayFilters None { get; } = new();
    [System.Text.Json.Serialization.JsonIgnore]
    public bool Active => !string.IsNullOrWhiteSpace(Symbol) || MinRank.HasValue ||
        Strategies.Length + BuyExchanges.Length + SellExchanges.Length != 0;

    public BotDisplayFilters Validate()
    {
        static bool Valid(string[]? values, string[] names) => values is not null &&
            values.Length <= names.Length && values.All(names.Contains) && values.Distinct().Count() == values.Length;
        if (Symbol == null || Symbol.EnumerateRunes().Count() > 200 || MinRank is < 0 or > 9007199254740991 ||
            !Valid(Strategies, Modes) || !Valid(BuyExchanges, Venues) || !Valid(SellExchanges, Venues))
            throw new ArgumentException("请检查等级、币种、策略和交易所。");
        return this;
    }
    public bool Same(BotDisplayFilters other) => Symbol == other.Symbol && MinRank == other.MinRank &&
        Strategies.SequenceEqual(other.Strategies) && BuyExchanges.SequenceEqual(other.BuyExchanges) &&
        SellExchanges.SequenceEqual(other.SellExchanges);

    internal static string Venue(string? value) => BotMessageZone.Clean(value ?? "").ToUpperInvariant() switch
    {
        "GT" or "GATE.IO" => "GATE", "BY" => "BYBIT", "BG" => "BITGET", "BN" => "BINANCE",
        "AS" => "ASTER", "OK" or "OKEX" => "OKX", "HL" or "HY" or "HYPER" => "HYPERLIQUID",
        var canonical => canonical
    };
    private static string Strategy(string mode) => mode.ToUpperInvariant() switch
    {
        "现现"=>"SS", "期期"=>"FF", "现期"=>"SF", "期现"=>"FS", var canonical=>canonical
    };
    private static Regex Pattern(string expression) => new(expression,
        RegexOptions.IgnoreCase | RegexOptions.CultureInvariant, TimeSpan.FromMilliseconds(80));
    private static readonly Regex Separators = Pattern(@"[\s,，、;；]+");
    private static readonly Regex AssetNamespace = Pattern(@"^(?:name|symbol):[^:]+:");
    private static readonly Regex Rank = Pattern(@"^R([0-9]+)(\++(?=\s|$))?(?:(?:\s+[+−-]?|[+−-])[0-9]+(?:\.[0-9]+)?\s*%)?$");
    private static readonly Regex HeadMode = Pattern(@"^(SS|FF|FS|SF|现现|期期|期现|现期)(?=$|\s)");
    private static readonly Regex ShortLegs = Pattern(@"^([\w.:-]+)\s*(?:→|->|⇒)\s*([\w.:-]+)$");
    private static readonly Regex NamedLegs = Pattern(@"^(?:买入|买|做多)\s+([\w.:-]+)(?:\s+(?:现货|合约|永续))?(?:\s+[\d.,Ee+-]+)?\s*(?:→|->|⇒|➡️?)\s*(?:卖出|卖|做空)\s+([\w.:-]+)(?=\s|$)");
    private static readonly Regex PairedLegs = Pattern(@"^(?:多|买)\s+([\w.:-]+)(?:\s+(?:现货|合约|永续))?\s*/\s*(?:空|借卖|卖)\s+([\w.:-]+)(?=\s|$)");
    private static readonly Regex Topic = Pattern(@"^\[Binance\s*/\s*Aster\s+专题价差\]");
    private static readonly Regex TopicRow = Pattern(@"^\d+[.、)]\s*(\S+)$");

    private static double? Level(string? field)
    {
        var match = Rank.Match(field ?? "");
        return match.Success && double.TryParse(match.Groups[1].Value, NumberStyles.None,
            CultureInfo.InvariantCulture, out var level) ? level : null;
    }
    public bool Matches(string symbol,string mode,double? level,string? buy,string? sell)
    {
        if (!Active) return true;
        if (MinRank is long min && !(level >= min)) return false;
        if (Strategies.Length != 0 && !Strategies.Contains(Strategy(mode))) return false;
        if (BuyExchanges.Length != 0 && !BuyExchanges.Contains(Venue(buy))) return false;
        if (SellExchanges.Length != 0 && !SellExchanges.Contains(Venue(sell))) return false;
        if (Symbol.Length == 0) return true;
        var names = Separators.Split(BotMessageZone.Clean(Symbol)).Where(s=>s.Length>0);
        return !names.Any() || names.Contains(BotMessageZone.Clean(symbol), StringComparer.OrdinalIgnoreCase);
    }
    public bool MatchesCard(string symbol,string mode,double? level,string? buy,string? sell) =>
        !Active || Matches(AssetNamespace.Replace(symbol,""),mode,level,buy,sell);
    internal bool MatchesRoute(string symbol,string mode,string rank,string buy,string sell) =>
        Matches(symbol,mode,Level(rank),buy,sell);

    private static string? RankTag(string? field)
    {
        var match=Rank.Match(field??"");
        if(!match.Success)return null;
        var digits=match.Groups[1].Value.TrimStart('0');
        return "R"+(digits.Length==0?"0":digits)+(match.Groups[2].Success?"+":"");
    }
    private sealed record Signal(string Symbol,string Mode,string? RankTag,string Buy,string Sell);
    private static string[] Fields(string line) => line.Split(['|','·'],StringSplitOptions.TrimEntries);
    private static Signal From(string symbol,string mode,string? rankTag,Match? legs) =>
        new(symbol,Strategy(mode),rankTag,Venue(legs?.Groups[1].Value),Venue(legs?.Groups[2].Value));
    private static Signal? Headline(string title)
    {
        var fields = Fields(title);
        var first = RankTag(fields[0]);
        var i = (first!=null || fields[0]=="专题") && fields.Length>2 && HeadMode.IsMatch(fields[2]) ? 2 : 1;
        if (fields.Length <= i) return null;
        var mode = HeadMode.Match(fields[i]);
        if (!mode.Success) return null;
        var tail = fields.Skip(i+1).ToArray();
        var level = RankTag(fields[i][mode.Length..].Trim()) ?? (i==2 ? first : null) ??
            tail.Select(RankTag).FirstOrDefault(n=>n!=null);
        return From(fields[i-1],mode.Groups[1].Value,level,tail.Select(s=>ShortLegs.Match(s)).FirstOrDefault(m=>m.Success));
    }

    private static bool ShowLink(CardLink link, IEnumerable<Signal> visible)
    {
        if (!Uri.TryCreate(link.Url,UriKind.Absolute,out var uri)) return true;
        var parts=System.Web.HttpUtility.ParseQueryString(uri.Query)["combo"]?.Split('.');
        if (parts is not {Length:>=4}) return true;
        return visible.Any(s=>s.Mode==Strategy(parts[0]) && s.Symbol.Equals(parts[1],StringComparison.OrdinalIgnoreCase) &&
            s.Buy==Venue(parts[2]) && s.Sell==Venue(parts[3]));
    }

    internal static Match PinDirection(string legs)
    {
        var named=NamedLegs.Match(legs);
        return named.Success?named:ShortLegs.Match(Fields(legs)[0]);
    }

    // R in an asset name, shared warning or P-priority label is not the
    // signal's rank. Use the same source fields as filtering and the web app.
    public static IEnumerable<string> RankTags(IncomingMessage message)
    {
        var lines=(message.Card?.Body??message.Text).ReplaceLineEndings("\n").Split('\n').Select(BotMessageZone.Clean).ToArray();
        var first=lines.FirstOrDefault(s=>s.Length>0)??"";
        var heading=BotMessageZone.Clean(message.Card?.Title??"");
        if(heading is "" or "机器人消息")heading=first;
        var cluster=BotMessageZone.Cluster.IsMatch(heading);
        var grouped=cluster||Topic.IsMatch(heading);
        foreach(var line in lines)
        {
            if(cluster&&BotMessageZone.PinRoute.IsMatch(line))
            {
                if(RankTag(Fields(line)[0]) is {} pin)yield return pin;
            }
            else if(!cluster&&BotMessageZone.NumberedRoute.IsMatch(line))
            {
                grouped=true;
                if(RankTag(Fields(line).ElementAtOrDefault(2)) is {} route)yield return route;
            }
        }
        if(!grouped&&(Headline(heading)??Headline(first))?.RankTag is {} rank)yield return rank;
    }

    internal IncomingMessage? Apply(IncomingMessage? original)
    {
        if (!Active || original is null) return original;
        var card=original.Card;
        var lines=(card?.Body??original.Text).ReplaceLineEndings("\n").Split('\n');
        var normalized=lines.Select(BotMessageZone.Clean).ToArray();
        var first=normalized.FirstOrDefault(s=>s.Length>0)??"";
        var heading=BotMessageZone.Clean(card?.Title??"");
        if (heading is "" or "机器人消息") heading=first;
        var cluster=BotMessageZone.Cluster.IsMatch(heading);
        var topic=Topic.IsMatch(heading)||normalized.Any(s=>Topic.IsMatch(s));
        var fields=Fields(heading);
        var blocks=new List<(int Index,Signal Route)>();
        bool Allowed(Signal s)=>Matches(s.Symbol,s.Mode,Level(s.RankTag),s.Buy,s.Sell);
        for(var i=0;i<normalized.Length;i++)
        {
            var line=normalized[i];
            if(cluster)
            {
                var pin=BotMessageZone.PinRoute.Match(line);
                if(!pin.Success)continue;
                var legs=line[pin.Length..].Trim();
                var pair=PinDirection(legs);
                blocks.Add((i,From(fields.ElementAtOrDefault(1)??"",pin.Groups[1].Value,
                    RankTag(Fields(line)[0]),pair)));
            }
            else if(BotMessageZone.NumberedRoute.Match(line) is {Success:true} head)
            {
                var row=Fields(line);
                blocks.Add((i,From(row[0][head.Length..].Trim(),head.Groups[1].Value,
                    RankTag(row.ElementAtOrDefault(2)),PairedLegs.Match(row.ElementAtOrDefault(1)??""))));
            }
            else if(topic && TopicRow.Match(Fields(line)[0]) is {Success:true} coin)
                blocks.Add((i,From(coin.Groups[1].Value,"FF",null,PairedLegs.Match(Fields(line).ElementAtOrDefault(1)??""))));
        }
        if(blocks.Count==0)
        {
            var signal=Headline(heading)??Headline(first);
            if(signal is null)return null;
            var direction=normalized.Select(s=>NamedLegs.Match(s)).FirstOrDefault(m=>m.Success);
            if(direction is not null)signal=signal with{Buy=Venue(direction.Groups[1].Value),Sell=Venue(direction.Groups[2].Value)};
            return Allowed(signal)?original:null;
        }
        var visible=blocks.Where(b=>Allowed(b.Route)).ToArray();
        if(visible.Length==0)return null;
        if(visible.Length==blocks.Count)return original;
        var end=cluster ? Array.FindIndex(normalized,blocks[^1].Index+1,s=>BotMessageZone.Notice.IsMatch(s)) : -1;
        if(end<0)end=lines.Length;
        var kept=new List<string>();
        for(var i=0;i<blocks.Count;i++)
            if(visible.Contains(blocks[i]))kept.AddRange(lines[blocks[i].Index..(i+1<blocks.Count?blocks[i+1].Index:end)]);
        kept.AddRange(lines[end..]);
        var body=string.Join('\n',kept).TrimEnd();
        var title=cluster ? BotMessageZone.Count.Replace(heading,visible.Length+"组",1) :
            (topic?"[Binance / Aster 专题价差]":"DEX 套利")+"｜"+visible.Length+"组";
        var result=card is null ? new MessageCard(title,body,[]) :
            card with{Title=title,Body=body,Buttons=card.Buttons.Where(b=>ShowLink(b,visible.Select(v=>v.Route))).ToArray()};
        return original with{Text=title+"\n"+body,Card=result};
    }
}
