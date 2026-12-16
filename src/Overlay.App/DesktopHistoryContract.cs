using System.Text.Json;
using System.Windows.Threading;
using Overlay.Core;

namespace Overlay.App;

public partial class MainWindow
{
    private async Task CheckDesktopHistoryAsync(Action<string> publish, CloudMessageSource cloud, List<string> checks)
    {
        static void Require(bool ok, string name)
        {
            if (!ok) throw new InvalidOperationException("Desktop history: " + name);
        }
        var sample = JsonSerializer.SerializeToElement(new
        {
            id = new string('0',64), groupId = new string('a',64), sentAt = "2026-07-05T10:20:30.000Z",
            title = "示例 | SF | R2 +1.50%", body = "甲→乙\n🔔"
        });
        Require(DesktopMessageWindow.Proof(sample) == "2cecc14474b50cae954afb95ddac957ebbd250dff1b0ed6bd882b2b5d3e02ca4",
            "UTF-8 proof must match the Python evaluator");
        checks.Add("desktop_history_hash_matches_server_for_non_ascii_content");

        var group = "oc_history_fixture";
        var groupId = CloudMessageSource.GroupHash(group);
        var when = DateTimeOffset.UtcNow.AddMinutes(-4);
        string Key(int i) => PublicWebPublisher.Digest("window-" + i);
        var rows = Enumerable.Range(0, 101).Select(i => JsonSerializer.SerializeToElement(new
        {
            id = Key(i), groupId, senderType = "bot", sentAt = when.AddSeconds(i),
            title = "Synthetic " + i, body = "Fixture " + i, actions = Array.Empty<object>()
        })).ToArray();
        int before = soundRequests;
        var rev = 600;
        async Task Apply(int length, Dictionary<string,string> actions, int omit = -1)
        {
            var revision = ++rev;
            var coverage = rows.Take(length).TakeLast(100).Where(x => x.GetProperty("id").GetString()!=Key(omit))
                .Select(DesktopMessageWindow.Proof).ToArray();
            var state = JsonSerializer.Serialize(new
            {
                cloudMode=true, sourceConnected=true, pushBinding=new { protocol=1,bound=true,canManage=true },
                desktopRules=new { revision, messages=actions, cards=new {},desktopEnabled=true,cardsEnabled=true,messageWindow=coverage },
                groups=new[] { new {id=group,groupId,name="Fixture"} },
                messages=rows.Take(length).TakeLast(30).Reverse(),pinned=(object?)null,pinnedGroupId=""
            });
            publish(state);
            for(var i=0; i<300 && cloud.Rules.Revision!=revision; i++) await Task.Delay(20);
            Require(cloud.Rules.Revision==revision,"state not received");
            await ReadAsync();
            await Dispatcher.InvokeAsync(()=>{},DispatcherPriority.ApplicationIdle);
            UpdateLayout();
            Require(shownCloud?.Rules.Revision==revision,"partial frame");
            Require(soundRequests==before,"history replayed a sound");
        }
        bool Shown(int i) => displayed.Any(m=>m.Id==Key(i)) && readingQueue.Any(m=>m.Id==Key(i));
        var selected = new Dictionary<string,string>{{Key(0),"hide"},{Key(1),"mute"}};
        foreach (var count in new[]{30,31,32,60,90,100})
        {
            await Apply(count,selected);
            Require(!Shown(0) && Shown(1) && Shown(2) && Shown(count-1),"rollover lost decision");
            Require(displayed.Count==count-1 && MessageView.CountMuteBadges(this)==1,"wrong visible count or badge");
        }
        checks.Add("actual_window_keeps_100_session_rows_with_30_transport_and_no_replayed_sound");
        await Apply(100,new(){{Key(2),"hide"},{Key(0),"mute"}});
        Require(Shown(0) && Shown(1) && !Shown(2) && displayed.Count==99 &&
            MessageView.CountMuteBadges(this)==1 && shownCloud!.Rules.MutedMessageIds().SetEquals(new[]{Key(0)}),"retained hide/mute swap");
        await Apply(100,new());
        Require(displayed.Count==100 && Shown(0) && Shown(2) && MessageView.CountMuteBadges(this)==0,"unblock all");
        checks.Add("offscreen_hide_mute_and_unblock_update_without_replaying_history");
        await Apply(100,new(),2);
        Require(!Shown(2) && displayed.Count==99 && Shown(1) && Shown(99),"only an unverified offscreen row is hidden");
        await Apply(100,new(),99);
        Require(Shown(2) && !Shown(99) && displayed.Count==99,"unchecked live row bypassed proof");
        await Apply(101,new());
        Require(!Shown(0) && Shown(1) && Shown(99) && Shown(100) && displayed.Count==100,"101st row must evict exactly one");
        checks.Add("missing_checks_hide_only_affected_rows_and_101_evicts_only_oldest");
        using var diagnostic=JsonDocument.Parse(DiagnosticSnapshot());
        Require(diagnostic.RootElement.GetProperty("desktopHistoryProofs").GetInt32()==100 &&
                diagnostic.RootElement.GetProperty("desktopHiddenVisible").GetInt32()==0,"anonymous history counters");
        var edited = System.Text.Json.Nodes.JsonNode.Parse(rows[100].GetRawText())!.AsObject();
        edited["title"]="Edited content";
        rows[100]=JsonSerializer.SerializeToElement(edited);
        await Apply(101,new());
        Require(!Shown(100) && Shown(99) && !shownCloud!.Rules.SoundOrdinary(Key(100)),
            "edited message authorized earlier text");
        checks.Add("same_id_new_content_cannot_authorize_old_text_or_sound");

        var duplicate = new string('a',64);
        var malformed = JsonSerializer.SerializeToElement(new {messageWindow=new[]{duplicate,duplicate}});
        try
        {
            new DesktopMessageWindow().Apply(DesktopRuleDecisions.Empty,malformed,
                JsonSerializer.SerializeToElement(Array.Empty<object>()),Array.Empty<IncomingMessage>());
            throw new InvalidOperationException("duplicate coverage accepted");
        }
        catch(JsonException){ checks.Add("duplicate_history_proof_is_rejected"); }
    }
}
