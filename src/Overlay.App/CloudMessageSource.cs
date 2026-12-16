using System.Text.Json;
using System.IO;
using System.Net.Http;
using Overlay.Core;
namespace Overlay.App;

// A view can be held for reading, but an old decision is never a credential
// for a later response. Only the window's last delivered frame may be kept.
internal enum CloudPhase { Waiting, Live, Holding, Expired }
internal sealed record CloudFrame(DesktopRuleDecisions Rules, IReadOnlyDictionary<string,string> Groups,
    string PinnedGroupId, IncomingMessage? Pinned, IReadOnlyList<IncomingMessage> PinnedHistory,
    string PinHistorySignature, JsonElement? Opportunities, DateTimeOffset CheckedAt, long Stamp, long Epoch, long SourceRevision,
    BotToneState? BotTones=null);

internal sealed class CloudMessageSource : IMessageSource
{
    private readonly CancellationTokenSource stop=new();
    private readonly object gate=new();
    private readonly Dictionary<string,DateTimeOffset> seen=new(StringComparer.Ordinal);
    private readonly Queue<IncomingMessage> pending=new();
    private readonly DesktopMessageWindow messageWindow=new();
    private readonly Task worker;
    private readonly Func<object,CancellationToken,Task<JsonDocument>> request;
    private Dictionary<string,string>? known;
    private readonly Dictionary<string,JsonElement> cached=new(StringComparer.Ordinal);
    private readonly TimeSpan pollInterval;
    private readonly string pushCode;
    private readonly TimeProvider clock;
    private CloudFrame? verified;
    private long epoch;
    private bool interrupted;
    private DateTimeOffset muteThrough;
    private readonly SemaphoreSlim refresh=new(0,1);
    private static bool Temporary(Exception error)=>error is IOException or OperationCanceledException or TimeoutException ||
        error is HttpRequestException http && (http.StatusCode is null || (int)http.StatusCode is 408 or 425 or 429 or >=500 and <600);
    private CloudPhase Phase(CloudFrame? frame)
    {
        if(frame is null||frame.Epoch!=epoch)return CloudPhase.Waiting;
        var elapsed=clock.GetElapsedTime(frame.Stamp);
        if(elapsed>=TimeSpan.FromSeconds(60))return CloudPhase.Waiting;
        if(elapsed>=TimeSpan.FromSeconds(10))return CloudPhase.Expired;
        return TransportConnected&&ReferenceEquals(frame,verified)?CloudPhase.Live:CloudPhase.Holding;
    }
    internal CloudPhase Display(CloudFrame? previous,out CloudFrame? frame,out IReadOnlyList<IncomingMessage> messages,out DateTimeOffset soundAfter)
    {
        lock(gate)
        {
            soundAfter=muteThrough;
            if(Phase(verified)==CloudPhase.Live)
            {
                frame=verified;messages=pending.ToArray();pending.Clear();
                return CloudPhase.Live;
            }
            var phase=Phase(previous);
            frame=phase==CloudPhase.Waiting?null:previous;
            messages=[];
            return phase;
        }
    }
    internal CloudPhase StatusOf(CloudFrame? frame){lock(gate)return Phase(frame);}
    private void Reject()
    {
        foreach(var message in pending)seen.Remove(message.Id);
        epoch++;verified=null;pending.Clear();
        Rules=DesktopRuleDecisions.Blocked;RulesConnected=TransportConnected=false;
        interrupted=true;State=LinkState.Reconnecting;
    }
    internal void InvalidateRules()
    {
        lock(gate){Reject();if(refresh.CurrentCount==0)refresh.Release();}
        Activity?.Invoke();
    }
    internal bool CanManage=>RulesConnected&&pushCode.Length>0;
    internal event Action? Activity;
    internal LinkState State{get;private set;}=LinkState.Connecting;
    internal bool StateLoaded{get;private set;}
    private bool sourceConnected;
    private long sourceRevision;
    internal IReadOnlyDictionary<string,string> Groups{get;private set;}=new Dictionary<string,string>();
    internal IncomingMessage? Pinned{get;private set;}
    internal IReadOnlyList<IncomingMessage> PinnedHistory{get;private set;}=[];
    internal string PinHistorySignature{get;private set;}="";
    internal string PinnedGroupId{get;private set;}="";
    internal JsonElement? Opportunities{get;private set;}
    internal DesktopRuleDecisions Rules{get;private set;}=DesktopRuleDecisions.Empty;
    internal bool RulesConnected{get;private set;}
    internal bool TransportConnected{get;private set;}
    internal DateTimeOffset StartedAt{get;}=DateTimeOffset.UtcNow;
    public bool IsRealConnection=>State==LinkState.Connected;
    public string Mode=>pushCode.Length>0&&!RulesConnected&&State!=LinkState.Connecting?"推送码规则暂不可用 · 已暂停接收，请检查绑定或稍后重试":State==LinkState.Connected?"已连接 · 云端唯一接收源":State==LinkState.Connecting?"连接云端中":"云端暂不可用 · 不会启动本地飞书连接";
    internal CloudMessageSource(Func<object,Task<JsonDocument>>? transport=null,TimeSpan? interval=null,Func<object,CancellationToken,Task<JsonDocument>>? cancellableTransport=null,string pushCode="",TimeProvider? clock=null)
    {
        if(pushCode.Length!=0&&!DesktopPushBinding.Valid(pushCode))throw new ArgumentException("Invalid push code");
        this.pushCode=pushCode;this.clock=clock??TimeProvider.System;
        Rules=pushCode.Length>0?DesktopRuleDecisions.Blocked:DesktopRuleDecisions.Empty;
        request=cancellableTransport??(transport is null?(payload,token)=>PublicWebPublisher.SendControlAsync("/radar/api/robot-push/control",payload,token):(payload,_)=>transport(payload));
        pollInterval=interval??TimeSpan.FromSeconds(3);worker=Task.Run(PollAsync);
    }
    internal static string GroupHash(string id)=>id.Length==64 && id.All(Uri.IsHexDigit)?id.ToLowerInvariant():PublicWebPublisher.Digest(id);
    internal static IncomingMessage ParseMessage(JsonElement raw,IReadOnlyDictionary<string,string> mapping)
    {
        var group=raw.GetProperty("groupId").GetString()??"";
        if(!mapping.TryGetValue(group,out var source)||raw.GetProperty("senderType").GetString()!="bot")throw new JsonException();
        var id=raw.GetProperty("id").GetString()??"";var title=raw.GetProperty("title").GetString()??"";var body=raw.GetProperty("body").GetString()??"";
        if(id.Length!=64||!id.All(Uri.IsHexDigit)||body.Length>16000||title.Length>1024)throw new JsonException();
        var actions=raw.GetProperty("actions").EnumerateArray().Take(9).Select(a=>new CardLink(a.GetProperty("label").GetString()??"",a.GetProperty("url").GetString()??"")).ToArray();
        if(actions.Length>8||actions.Any(a=>a.Label.Length>128||!MessageCardParser.SafeUrl(a.Url)))throw new JsonException();
        var sent=raw.GetProperty("sentAt").GetDateTimeOffset();
        if(sent>DateTimeOffset.UtcNow.AddMinutes(1))throw new JsonException();
        return new(id,source,"",body,sent,SenderKind.Bot,"","cloud",new MessageCard(title,body,actions,raw.TryGetProperty("headerTone",out var tone)&&tone.ValueKind==JsonValueKind.String?MessageCard.SafeTone(tone.GetString()):"grey",IsMarkdown:true));
    }
    private async Task PollAsync()
    {
        var failures=0;
        while(!stop.IsCancellationRequested)
        {
            long requestEpoch;
            lock(gate)requestEpoch=epoch;
            try
            {
                object payload=known is null?new{action="state",desktopRules=1,pushCode,pinHistory=1}:(object)new{action="state",known,desktopRules=1,pushCode,pinHistory=1};
                using var result=await request(payload,stop.Token);
                var root=result.RootElement;if(!root.GetProperty("cloudMode").GetBoolean())throw new JsonException();
                var nextRules=DesktopPushBinding.ValidateState(root,pushCode);
                var tones=pushCode.Length==8&&root.TryGetProperty("botTones",out var settings)?BotToneState.Parse(settings):null;
                var conditional=root.TryGetProperty("protocol",out var protocol)&&protocol.ValueKind==JsonValueKind.Number&&protocol.GetInt32()==1;
                Dictionary<string,string>? nextKnown=null;
                if(conditional)
                {
                    nextKnown=new(StringComparer.Ordinal);
                    foreach(var part in new[]{"groups","messages","pin","opportunities"})
                    {
                        var revision=root.GetProperty("revisions").GetProperty(part).GetString()??"";
                        if(revision.Length!=64||!revision.All(Uri.IsHexDigit))throw new JsonException();
                        nextKnown[part]=revision;
                        foreach(var field in part=="pin"?new[]{"pinned","pinnedGroupId"}:new[]{part})
                            if(!root.TryGetProperty(field,out _) && (known?.GetValueOrDefault(part)!=revision||!cached.ContainsKey(field)))throw new JsonException();
                    }
                }
                JsonElement Field(string name)=>root.TryGetProperty(name,out var value)?value:conditional&&cached.TryGetValue(name,out value)?value:throw new JsonException();
                var groups=new Dictionary<string,string>(StringComparer.Ordinal);var mapping=new Dictionary<string,string>(StringComparer.Ordinal);
                foreach(var item in Field("groups").EnumerateArray().Take(2001))
                {
                    var id=item.GetProperty("id").GetString()??"";var hash=item.GetProperty("groupId").GetString()??"";var name=item.GetProperty("name").GetString()??"";
                    if(!id.StartsWith("oc_",StringComparison.Ordinal)||id.Length>256||name.Length>256||hash!=GroupHash(id))throw new JsonException();
                    groups[id]=name;mapping[hash]=id;
                }
                if(groups.Count>2000)throw new JsonException();
                var normal=Field("messages").EnumerateArray().Take(101).Select(m=>ParseMessage(m,mapping)).ToArray();
                if(normal.Length>100)throw new JsonException();
                var pinHash=Field("pinnedGroupId").GetString()??"";
                var pin=Field("pinned");var selected=mapping.GetValueOrDefault(pinHash)??"";
                var pinned=pin.ValueKind==JsonValueKind.Null?null:ParseMessage(pin,mapping);
                if(pinned is not null&&pinned.SourceId!=selected)throw new JsonException();
                var history=root.TryGetProperty("pinnedHistory",out var archive)?archive.EnumerateArray().Take(6).Select(m=>ParseMessage(m,mapping)).ToArray():pinned is null?Array.Empty<IncomingMessage>():new[]{pinned};
                if(history.Length>5||history.Any(m=>m.SourceId!=selected)||history.Select(m=>m.Id).Distinct().Count()!=history.Length)throw new JsonException();
                var connected=root.GetProperty("sourceConnected").GetBoolean();
                lock(gate)
                {
                    if(requestEpoch!=epoch){known=null;cached.Clear();continue;}
                    if(interrupted||verified is not null&&clock.GetElapsedTime(verified.Stamp)>=TimeSpan.FromSeconds(10))
                        muteThrough=clock.GetUtcNow();
                    interrupted=false;
                    if(pushCode.Length>0)
                        messageWindow.Apply(nextRules,root.GetProperty("desktopRules"),Field("messages"),normal);
                    RulesConnected=true;Rules=nextRules;
                    Groups=groups;Pinned=pinned;PinnedHistory=history;PinHistorySignature=JsonSerializer.Serialize(history);PinnedGroupId=selected;StateLoaded=true;
                    Opportunities=root.TryGetProperty("opportunities",out var cards)?cards.Clone():conditional?Opportunities:null;
                    TransportConnected=true;
                    foreach(var key in seen.Where(p=>DateTimeOffset.UtcNow-p.Value>TimeSpan.FromMinutes(30)).Select(p=>p.Key).ToArray())seen.Remove(key);
                    foreach(var message in normal.OrderBy(m=>m.SentAt))
                    {if(DateTimeOffset.UtcNow-message.SentAt>=TimeSpan.FromMinutes(30)||seen.ContainsKey(message.Id))continue;if(seen.Count>=10000)throw new JsonException();seen[message.Id]=DateTimeOffset.UtcNow;if(pending.Count==100)pending.Dequeue();pending.Enqueue(message);}
                    // Only an explicit source transition restarts live following.
                    // A failed rule poll tells us nothing about that source.
                    if(connected&&!sourceConnected)sourceRevision++;
                    sourceConnected=connected;
                    verified=new(Rules,Groups,PinnedGroupId,Pinned,PinnedHistory,PinHistorySignature,Opportunities,clock.GetUtcNow(),clock.GetTimestamp(),epoch,sourceRevision,tones);
                    State=connected?LinkState.Connected:LinkState.Reconnecting;
                }
                // Retain only validated components, without re-serializing unchanged data.
                if(conditional)
                {
                    foreach(var field in new[]{"groups","messages","pinned","pinnedGroupId","opportunities"})
                        if(root.TryGetProperty(field,out var value))cached[field]=value.Clone();
                }
                else cached.Clear();
                known=nextKnown;
                failures=0;Activity?.Invoke();
            }
            catch(OperationCanceledException) when(stop.IsCancellationRequested){break;}
            catch(Exception error)
            {
                known=null;cached.Clear();
                var temporary=Temporary(error);
                lock(gate)
                {
                    // Keep the delivered-ID cache. Retrying a state read must
                    // never replay an entire window of alerts.
                    if(!temporary)Reject();
                    else
                    {
                        foreach(var message in pending)seen.Remove(message.Id);
                        RulesConnected=TransportConnected=false;interrupted=true;
                        Rules=DesktopRuleDecisions.Blocked;pending.Clear();State=LinkState.Reconnecting;
                    }
                }
                failures=temporary?Math.Min(5,failures+1):5;
                Activity?.Invoke();
            }
            var delay=failures==0||pollInterval<TimeSpan.FromSeconds(1)?pollInterval:TimeSpan.FromSeconds(1<<(failures-1));
            try{if(await refresh.WaitAsync(delay,stop.Token)){known=null;cached.Clear();}}
            catch(OperationCanceledException){break;}
        }
    }
    internal async Task SelectPinAsync(string id)
    {using var result=await request(new{action="pin",pinnedGroupId=id.Length==0?"":GroupHash(id)},stop.Token);if(!result.RootElement.GetProperty("saved").GetBoolean())throw new InvalidOperationException();}
    public Task<IReadOnlyList<IncomingMessage>> ReadAsync(CancellationToken cancellationToken)
    {cancellationToken.ThrowIfCancellationRequested();lock(gate){IReadOnlyList<IncomingMessage> result=pending.ToArray();pending.Clear();return Task.FromResult(result);}}
    public async ValueTask DisposeAsync(){stop.Cancel();await worker;stop.Dispose();refresh.Dispose();lock(gate)pending.Clear();}
}
