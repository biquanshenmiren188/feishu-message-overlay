using System.IO;
using System.Text.RegularExpressions;
using Overlay.Core;
namespace Overlay.App;

// Stable keys keep saved selections independent of the text shown in the UI.
public sealed record ToneProfile
{
    public int Volume {get;init;}=100;
    public Dictionary<string,string> Picks {get;init;}=new(StringComparer.Ordinal);
    internal static ToneProfile Default {get;}=new();
    internal string Pick(string key)=>Picks?.GetValueOrDefault(key)??"";
    internal ToneProfile Checked()
    {
        var valid=new Dictionary<string,string>(StringComparer.Ordinal);
        foreach(var (key,value) in (Picks??[]).Take(64))
            if(SignalBands.Keys.Contains(key)||SignalBands.Exact(key)==key)
                if(SignalBands.Known(value))valid[key]=value;
        return new(){Volume=Math.Clamp(Volume,0,100),Picks=valid};
    }
}
internal static class SignalBands
{
    internal static readonly string[] Keys=["R0","R1","R2","R3","band4","band6","band10"];
    internal static readonly string[] Captions=["R0","R1","R2","R3","R4–5","R6–9","≥ R10"];
    internal static readonly (string Edge,string Ink)[] Palette=[
        ("#64748B","#475569"),("#007F90","#006574"),("#2563EB","#1E52BC"),("#7C3AED","#6D28D9"),
        ("#B78100","#805900"),("#DB580B","#AB400A"),("#CE1953","#AC1243")];
    internal static readonly string[] Suggested=["tap","desk","drop","triple","steps","swap","long"];
    internal static readonly (string Id,string Title)[] Cues=[
        ("desk","办公双叮（钉钉风格）"),("bright","清亮双叮（钉钉风格）"),("tap","木琴轻点"),("drop","水晶叮咚"),
        ("triple","快速三连"),("steps","四音上行"),("swap","高低交替"),("long","两短一长")];
    internal static int Band(double? rank)=>rank switch{>=10=>6,>=6=>5,>=4=>4,>=3=>3,>=2=>2,>=1=>1,_=>0};
    internal static (string Edge,string Ink) Colors(double? level)=>level is null?("#8B95A5","#596271"):Palette[Band(level)];
    private static readonly Regex Marker=new(@"(?:^|[^a-zA-Z0-9_])[RrＲｒ]([0-9０-９]+)\b([+＋]*)",
        RegexOptions.CultureInvariant|RegexOptions.NonBacktracking);
    internal static string? Exact(string? raw)
    {
        var key=(raw??"").Trim().Normalize(System.Text.NormalizationForm.FormKC).ToUpperInvariant();
        if(!Regex.IsMatch(key,@"^R?[0-9]{1,32}\+*$",RegexOptions.NonBacktracking))return null;
        var digits=key.TrimStart('R').TrimEnd('+').TrimStart('0');
        return "R"+(digits.Length==0?"0":digits)+(key.EndsWith('+')?"+":"");
    }
    internal static bool Known(string? id)=>id is ""||Cues.Any(c=>c.Id==id)||Local(id);
    private static bool Local(string? path)=>path is {Length:>3 and <=1024}&&char.IsAsciiLetter(path[0])&&path[1]==':'&&
        Path.IsPathFullyQualified(path)&&Path.GetExtension(path).ToLowerInvariant() is ".mp3" or ".wav";
    internal static string? FileOf(string id)=>Cues.Any(c=>c.Id==id)?
        Path.Combine(AppContext.BaseDirectory,"audio","bot",id+".wav"):Local(id)?id:null;
    internal static string Pick(ToneProfile profile,IEnumerable<IncomingMessage> messages,bool spot)
    {
        if(profile.Picks.Count==0)return "";
        var best="";var highest="";var plus=false;
        foreach(var original in messages)
        {
            var message=BotMessageZone.Project(original,spot);
            if(message is null)continue;
            var text=(message.Card?.Title??"")+"\n"+(message.Card?.Body??message.Text);
            foreach(Match match in Marker.Matches(text))
            {
                var digits=match.Groups[1].Value.Normalize(System.Text.NormalizationForm.FormKC).TrimStart('0');
                if(digits.Length==0)digits="0";
                var suffix=match.Groups[2].Length>0;
                if(digits.Length<highest.Length||digits.Length==highest.Length&&
                    (string.CompareOrdinal(digits,highest)<0||digits==highest&&(!suffix||plus)))continue;
                var band=Keys[digits.Length>1?6:Band(digits[0]-'0')];
                var id=profile.Pick("R"+digits+(suffix?"+":""));
                if(id.Length==0)id=profile.Pick("R"+digits);
                if(id.Length==0)id=profile.Pick(band);
                if(id.Length==0)continue;
                best=id;highest=digits;plus=suffix;
            }
        }
        return best;
    }
}
