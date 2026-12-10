using System.Text.Json;
using System.Windows;
using System.Windows.Automation.Peers;
using System.Windows.Automation.Provider;
using System.Windows.Controls;
using System.Windows.Media;
using System.Windows.Threading;

namespace Overlay.App;

public partial class MainWindow
{
    private async Task VerifyCardSectionsAsync(Action<bool,string> check)
    {
        var now=DateTimeOffset.UtcNow;
        object Card(string id,string strategy,bool buySpot,bool sellSpot,string sell="binance")=>new
        {
            id,pair=id,asset=id,strategy,enteredAt=now,updatedAt=now,validUntil=now.AddMinutes(3),
            radarUrl="https://leida.shenmiren.work/radar/",v2Residual=new{level=2,bps=20},
            details=new{netBps=120,marketBps=130,p75Bps=140,legs=new[]
            {
                new{exchange="gate",symbol=id+"_USDT",spot=buySpot,volume=15000},
                new{exchange=sell,symbol=id+"USDT",spot=sellSpot,volume=19000}
            }}
        };
        var spot=Card("FET","SS",true,true);
        var snapshot=JsonSerializer.SerializeToElement(new{status="connected",receivedAt=now,snapshot=new
        {
            sampledAt=now,complete=true,
            active=new[]{spot,Card("ETH","SS",true,true),Card("BTC","FF",false,false),Card("SOL","SF",true,false),Card("UNI","FS",false,true)},
            retained=new[]{new{card=Card("OLD","SS",true,true),expiredAt=now}}
        }});
        var rules=DesktopRuleDecisions.Parse(JsonSerializer.SerializeToElement(new
        {revision=1,desktopEnabled=true,cardsEnabled=true,messages=new{},cards=new Dictionary<string,string>{{"ETH","hide"},{"SOL","hide"}}}));
        var board=new OpportunityBoard{Rules=rules};
        var host=new Window{Content=board,Width=320,Height=550,WindowStyle=WindowStyle.None,ShowInTaskbar=false,Left=-12000,Top=-12000,ShowActivated=false};
        host.Show();
        try
        {
            IEnumerable<T> Descendants<T>(DependencyObject parent) where T:DependencyObject
            {
                for(var i=0;i<VisualTreeHelper.GetChildrenCount(parent);i++)
                {
                    var child=VisualTreeHelper.GetChild(parent,i);
                    if(child is T control)yield return control;
                    foreach(var nested in Descendants<T>(child))yield return nested;
                }
            }
            async Task Layout(){await Dispatcher.InvokeAsync(()=>{},DispatcherPriority.ApplicationIdle);host.UpdateLayout();}
            async Task Click(string text)
            {
                var button=Descendants<Button>(board).Single(b=>Equals(b.Content,text));
                var peer=new ButtonAutomationPeer(button);
                ((IInvokeProvider)peer.GetPattern(PatternInterface.Invoke)!).Invoke();
                await Layout();
            }
            string[] Rows()=>Descendants<OpportunityPresenter>(board).Select(p=>p.DataContext).OfType<OpportunityItem>().Select(row=>OpportunityModel.Asset(row.Entry.Data)).Order().ToArray();
            board.Update(snapshot,true,now,true);await Layout();
            check(Rows().SequenceEqual(["BTC","UNI"])&&board.ActiveCount==2&&board.BlockedCount==1,"regular cards include only permitted non-SS pairs");
            board.SetZone(true,now);await Layout();
            check(Rows().SequenceEqual(["FET","OLD"])&&board.VisibleCount==2&&board.ActiveCount==1&&board.BlockedCount==1,"SS zone has its own active, retained and blocked counts");
            var cardHeight=Descendants<OpportunityPresenter>(board).First().ActualHeight;
            var changes=0;board.ListViewChanged+=()=>changes++;
            await Click("列表");
            check(board.IsListView&&changes==1&&Rows().SequenceEqual(["FET","OLD"]),"list toggle preserves the current SS pairs");
            var row=Descendants<OpportunityPresenter>(board).First();
            var values=string.Join(" ",Descendants<TextBlock>(row).Select(label=>label.Text));
            check(row.ActualHeight<cardHeight&&values.Contains("GATE 现货")&&values.Contains("BINANCE 现货")&&values.Contains("充/提")&&values.Contains("1.20%"),"compact SS row shows both spot legs, transfers and net yield");
            var actions=Descendants<Button>(row).Select(b=>b.Content).ToArray();
            check(actions.Contains("复制")&&actions.Contains("雷达 ↗")&&actions.Contains("管理")&&!actions.Contains("复制 GC"),"SS list keeps supported actions");
            await Click("已屏蔽 1");
            check(board.IsShowingBlocked&&Rows().SequenceEqual(["ETH"])&&board.ActiveCount==1,"blocked SS preview only shows the hidden SS pair");
            board.SetZone(false,now);await Layout();
            check(!board.IsShowingBlocked&&board.IsListView&&Rows().SequenceEqual(["BTC","UNI"]),"zone switch exits the blocked preview and preserves list preference");
            await Click("已屏蔽 1");check(Rows().SequenceEqual(["SOL"]),"regular blocked preview excludes hidden SS cards");
            board.Rules=DesktopRuleDecisions.Blocked;board.Update(snapshot,true,now,true);await Layout();
            check(!board.IsShowingBlocked&&board.BlockedCount==0&&Rows().Length==0,"unverified profile hides rows and clears blocked preview");
            board.SetZone(true,now);
            board.Rules=DesktopRuleDecisions.Parse(JsonSerializer.SerializeToElement(new
                {revision=2,desktopEnabled=true,cardsEnabled=false,messages=new{},cards=new{}}));
            board.ManageRules=_=>Task.FromResult(default(JsonElement));board.Update(snapshot,true,now,true);await Layout();
            check(board.BlockedCount==3&&board.ActiveCount==0&&Rows().Length==0,"signed paused card policy scopes all three hidden SS snapshots");
            await Click("已屏蔽 3");
            check(Descendants<TextBlock>(board).Any(label=>label.Text=="已屏蔽 · 已失效")&&
                Descendants<Button>(board).Where(b=>Equals(b.Content,"管理")).Count(b=>b.IsEnabled)==3,"paused verified profile can manage snapshots and sees expired marker");
            board.Rules=DesktopRuleDecisions.Empty;board.ManageRules=null;board.Update(snapshot,true,now,true);await Layout();
            check(!board.IsShowingBlocked&&board.BlockedCount==0&&Rows().Length==3&&
                !Descendants<Button>(board).Any(b=>Equals(b.Content,"管理")&&b.IsEnabled),"unbound view restores public SS rows without access to profile actions");
            board.SetZone(false,now);
            board.Rules=rules;board.SetZone(true,now.AddSeconds(31));await Layout();
            check(Rows().SequenceEqual(["FET"])&&board.ActiveCount==0,"expired retained cards leave list and stale cards are never active");
            board.ResetIdentity();await Layout();
            check(board.Model.Cards.Count==0&&board.VisibleCount==0&&board.BlockedCount==0&&Rows().Length==0,"identity reset clears all section rows and counts");
            var code=OpportunityModel.CopyStrategy(JsonSerializer.SerializeToElement(spot));
            check(code=="ASTRO-QUICK-COPY:\n{\n  \"type\": \"SS\",\n  \"name\": \"FET\",\n  \"buyEx\": \"gate\",\n  \"sellEx\": \"binance\"\n}","ordinary SS copy matches the Astro clipboard format");
            foreach(var invalid in new[]{Card("FET","SS",false,true),Card("FET","SS",true,false),Card("FET","SS",true,true,"gate")})
                check(OpportunityModel.CopyStrategy(JsonSerializer.SerializeToElement(invalid)) is null,"invalid SS route cannot create an Astro payload");
        }
        finally{host.Close();}
    }
}
