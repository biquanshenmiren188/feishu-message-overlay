using System.IO;
using System.Security.Cryptography;
using System.Text.Json;
using Overlay.Core;

namespace Overlay.App;

// Optional settings live outside DesktopRuleDecisions. A malformed sound must
// never hide a valid feed or invalidate an already verified reading position.
internal sealed record BotToneState(long Revision,ToneProfile? Tones)
{
    internal static BotToneState? Parse(JsonElement data)
    {
        try
        {
            if(data.GetProperty("protocol").GetInt32()!=1)return null;
            var revision=data.GetProperty("revision").GetInt64();
            var raw=data.GetProperty("tones");
            if(revision==0&&raw.ValueKind==JsonValueKind.Null)return new(0,null);
            if(revision<=0||raw.ValueKind!=JsonValueKind.Object)return null;
            var volume=raw.GetProperty("volume").GetInt32();
            if(volume is <0 or >100)return null;
            var profile=new ToneProfile{Volume=volume};
            foreach(var field in raw.GetProperty("picks").EnumerateObject())
            {
                var key=field.Name;
                var id=field.Value.GetString();
                if(profile.Picks.Count>=64||(!SignalBands.Keys.Contains(key)&&SignalBands.Exact(key)!=key)||
                    !SignalBands.Portable(id)||!profile.Picks.TryAdd(key,id!))return null;
            }
            return new(revision,profile);
        }
        catch(Exception e) when(e is KeyNotFoundException or InvalidOperationException or FormatException or ArgumentException or JsonException)
        {return null;}
    }
    internal static bool Same(ToneProfile a,ToneProfile b)=>a.Volume==b.Volume&&a.Picks.Count==b.Picks.Count&&
        a.Picks.All(x=>b.Picks.GetValueOrDefault(x.Key)==x.Value);

    internal static ToneProfile Combine(ToneProfile? portable,ToneProfile local)
    {
        if(portable is null)return local;
        var picks=new Dictionary<string,string>(portable.Picks);
        foreach(var (key,id) in local.Picks)
            if(SignalBands.Local(id))picks[key]=id;
        return portable with{Picks=picks};
    }
    internal static ToneProfile Portable(ToneProfile edit,ToneProfile prior)
    {
        var picks=new Dictionary<string,string>();
        foreach(var (key,id) in edit.Picks)
        {
            // A device-only clip overrides playback here, without clearing the
            // last shared sound for this rank on all other devices.
            var value=SignalBands.Local(id)?prior.Pick(key):id;
            if(SignalBands.Portable(value))picks[key]=value;
        }
        return new ToneProfile{Picks=picks,Volume=edit.Volume};
    }
}

internal sealed record BotDeviceChoice(BotDisplayFilters Filters,ToneProfile Draft)
{
    internal static BotDeviceChoice Empty {get;}=new(BotDisplayFilters.None,ToneProfile.Default);
}

// Only this Windows account can read the per-binding filters and local files.
// Never persist a remote profile over the user's unbound, pre-upgrade settings.
internal sealed class BotDeviceStore
{
    private readonly string? path;
    private readonly Dictionary<string,BotDeviceChoice> choices=new(StringComparer.Ordinal);
    internal bool Readable{get;private set;}=true;
    internal BotDeviceStore(string? path)
    {
        this.path=path;
        if(path==null)return;
        byte[]? raw=null;
        try
        {
            raw=CredentialVault.TransformPublisherKey(File.ReadAllBytes(path),false);
            var items=JsonSerializer.Deserialize<Dictionary<string,BotDeviceChoice>>(raw)??throw new JsonException();
            foreach(var (code,choice) in items)
            {
                if(code!=""&&!DesktopPushBinding.Valid(code)||choice?.Filters==null||choice.Draft==null)throw new JsonException();
                choices[code]=new(choice.Filters.Validate(),choice.Draft.Checked());
            }
        }
        catch(FileNotFoundException){}
        catch(DirectoryNotFoundException){}
        catch(Exception e) when(e is JsonException or IOException or UnauthorizedAccessException or CryptographicException or ArgumentException)
        {choices.Clear();Readable=false;}
        finally{if(raw!=null)CryptographicOperations.ZeroMemory(raw);}
    }
    internal BotDeviceChoice Read(string code)=>choices.GetValueOrDefault(code)??BotDeviceChoice.Empty;
    internal bool Has(string code)=>choices.ContainsKey(code);
    internal bool Save(string code,BotDeviceChoice choice)
    {
        if(!Readable||code!=""&&!DesktopPushBinding.Valid(code))return false;
        byte[]? raw=null;
        try
        {
            if(path!=null)
            {
                raw=JsonSerializer.SerializeToUtf8Bytes(new Dictionary<string,BotDeviceChoice>(choices){[code]=choice});
                LocalStorage.AtomicWrite(path,CredentialVault.TransformPublisherKey(raw,true));
            }
            choices[code]=choice;
            return true;
        }
        catch(Exception e) when(e is IOException or UnauthorizedAccessException or CryptographicException or JsonException)
        {return false;}
        finally{if(raw!=null)CryptographicOperations.ZeroMemory(raw);}
    }
}
