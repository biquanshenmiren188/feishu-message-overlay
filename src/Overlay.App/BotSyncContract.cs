using System.IO;
using System.Net;
using System.Net.Http;
using System.Text.Json;
using System.Threading.Channels;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Media;
using System.Windows.Media.Imaging;
using System.Windows.Threading;
using Overlay.Core;

namespace Overlay.App;

public partial class MainWindow
{
    private sealed class ProofClock : TimeProvider
    {
        private long elapsed;
        public override long TimestampFrequency=>1000;
        public override long GetTimestamp()=>Interlocked.Read(ref elapsed);
        // Advance the monotonic expiry clock independently of message wall times.
        public override DateTimeOffset GetUtcNow()=>DateTimeOffset.UtcNow;
        public void Advance(long ms)=>Interlocked.Add(ref elapsed,ms);
    }
    internal async Task RunBotSyncContractAsync(string directory)
    {
        if(!App.SmokeMode)throw new InvalidOperationException();
        var checks=new List<string>();
        void Check(bool passed,string name){if(!passed)throw new InvalidOperationException(name);checks.Add(name);}
        async Task Layout(){for(int i=0;i<3;i++){await Dispatcher.InvokeAsync(()=>{},DispatcherPriority.ApplicationIdle);UpdateLayout();}}
        void Picture(FrameworkElement visual,string name)
        {
            visual.UpdateLayout();
            var bmp=new RenderTargetBitmap((int)Math.Ceiling(visual.ActualWidth*1.5),(int)Math.Ceiling(visual.ActualHeight*1.5),144,144,PixelFormats.Pbgra32);
            var surface=new DrawingVisual();
            using(var ctx=surface.RenderOpen())ctx.DrawRectangle(Brushes.White,null,new Rect(0,0,visual.ActualWidth,visual.ActualHeight));
            bmp.Render(surface);bmp.Render(visual);
            var png=new PngBitmapEncoder();png.Frames.Add(BitmapFrame.Create(bmp));
            using var file=File.Create(Path.Combine(directory,name+".png"));png.Save(file);
        }
        var stamp=DateTimeOffset.UtcNow.AddMinutes(-3);
        var id=PublicWebPublisher.Digest("oc_synthetic");
        var pins=PublicWebPublisher.Digest("oc_synthetic_pin");
        IncomingMessage Example(string title,string body="盘口差 +0.12%")=>new("x","oc_synthetic","",body,stamp,SenderKind.Bot,"","cloud",new MessageCard(title,body,[]));
        var tones=new ToneSettingsWindow(ToneProfile.Default,AlertAudio.BundledPath){
            WindowStartupLocation=WindowStartupLocation.Manual,Left=-12000,Top=-12000,ShowInTaskbar=false,ShowActivated=false};
        ToneProfile recommended;
        try
        {
            tones.Show();await Layout();
            Check(tones.Profile.Picks.Count==0&&tones.Profile.Volume==100,"no custom settings leaves previous audio intact");
            tones.Recommend();await Layout();recommended=tones.Profile;
            Check(SignalBands.Keys.Select(recommended.Pick).SequenceEqual(SignalBands.Suggested),"seven suggested tones");
            Picture((FrameworkElement)tones.Content,"desktop-sound");
            tones.Recommend();Check(tones.Profile.Picks.Count==0,"undo keeps original choices");
            var waves=SignalBands.Cues.Select(c=>SignalBands.FileOf(c.Id)!).ToArray();
            Check(waves.Length==15&&waves.All(AlertAudio.IsSupported)&&waves.Select(path=>Convert.ToHexString(System.Security.Cryptography.SHA256.HashData(File.ReadAllBytes(path)))).Distinct().Count()==15,"fifteen different playable WAV files present");
            Check(SignalBands.FileOf("../notice.wav")==null&&SignalBands.FileOf("https://invalid.example/test.mp3")==null,"no remote preview or path traversal");
            Check(SignalBands.Pick(recommended,[Example("R2 +0.55%｜EXAMPLE｜FF｜GT→BY"),Example("R3 +1%｜EXAMPLE｜FF｜GT→OK")],false)=="triple","highest eligible tone in one batch");
            Check(SignalBands.Pick(recommended,[Example("R99+++｜EXAMPLE｜FF｜GT→OK")],false)=="long","high and plus levels");
            Check(SignalBands.Pick(recommended,[Example("R0｜EXAMPLE｜FF｜GT→OK")],false)=="tap","zero is a real rank");
            Check(SignalBands.Pick(recommended,[Example("R2｜R8｜FF｜GT→OK","警告：R55")],false)=="drop","rank precedes symbols and warnings");
            var mixed=Example("强信号聚集｜EXAMPLE｜2组同时 ACTIVE","R2｜FF｜买 GATE 永续 → 卖 BYBIT 永续\n净均 +0.1%\nR6｜SS｜买 GATE 现货 → 卖 OKX 现货\n净均 +0.4%");
            Check(SignalBands.Pick(recommended,[mixed],false)=="drop"&&SignalBands.Pick(recommended,[mixed],true)=="swap","project mixed pins before choosing rank");
            recommended.Picks["R12+"]="bright";
            Check(SignalBands.Pick(recommended,[Example("R12+｜EXAMPLE｜FF｜GT→OK")],false)=="bright","individual rank overrides the band");
            var test=new Preferences{DwellSeconds=7,AudioPath=AlertAudio.BundledPath,RankTones=recommended with{Volume=65}};
            Check(test.Save()&&Preferences.Load() is {DwellSeconds:7,RankTones.Volume:65} saved&&saved.RankTones.Pick("R12+")=="bright"&&saved.AudioPath==test.AudioPath,"save, reopen and retain previous preferences");
        }
        finally{tones.Close();}
        var filtered=new BotDisplayFilters{MinRank=2,Symbol="EXAMPLE3 TEST4",Strategies=["FF"],BuyExchanges=["GATE"],SellExchanges=["BYBIT"]};
        var chooser=new BotFilterWindow(filtered){WindowStartupLocation=WindowStartupLocation.Manual,Left=-12000,Top=-12000,ShowActivated=false};
        try
        {
            chooser.Show();await Layout();
            Check(chooser.ReadValues().Same(filtered),"filter editor round trip");
            Picture((FrameworkElement)chooser.Content,"desktop-filter");
            chooser.ShowValues(BotDisplayFilters.None);
            Check(!chooser.ReadValues().Active,"filter reset");
        }
        finally{chooser.Close();}
        var local=new ToneProfile{Picks=new(){["R1"]=@"C:\private\tone.wav"},Volume=21};
        var portable=new ToneProfile{Picks=new(){["R1"]="desk"},Volume=37};
        var outgoing=BotToneState.Portable(local,portable);
        Check(outgoing.Pick("R1")=="desk"&&outgoing.Volume==21&&!JsonSerializer.Serialize(outgoing).Contains("private"),"custom path cannot enter the wire data");
        Check(BotToneState.Combine(portable,local).Pick("R1")==local.Pick("R1"),"device clip overrides local playback");
        var privateFile=Path.Combine(directory,"synthetic-device.dpapi");
        var devices=new BotDeviceStore(privateFile);
        Check(devices.Save("12345678",new(filtered,local)),"encrypted local preferences saved");
        devices=new BotDeviceStore(privateFile);
        Check(devices.Read("12345678").Filters.Same(filtered)&&!devices.Read("87654321").Filters.Active&&
            !System.Text.Encoding.UTF8.GetString(File.ReadAllBytes(privateFile)).Contains("12345678"),"device filters scoped by code and not in plain text");
        File.Delete(privateFile);
        var now=DateTimeOffset.UtcNow;
        var levels=new[]{0,1,2,3,4,6,10};
        string[] edges=["#64748B","#007F90","#2563EB","#7C3AED","#B78100","#DB580B","#CE1953"];
        object Card(int level,string symbol)=>new{id=symbol,pair=symbol,asset=symbol,strategy="FF",enteredAt=now,updatedAt=now,validUntil=now.AddSeconds(5),trigger="v2_price_window",
            v2Residual=new{level,bps=33},details=new{netBps=34,marketBps=12,p75Bps=37,legs=new[]{
                new{exchange="gate",symbol=symbol+"_USDT",spot=false,volume=2200000},
                new{exchange="bybit",symbol=symbol+"USDT",spot=false,volume=1660000}}}};
        foreach(bool list in new[]{false,true})
        {
            opportunityBoard.SetListView(list,now);
            var grid=new System.Windows.Controls.Primitives.UniformGrid{Columns=3,Width=960,Background=Brushes.White,Resources=Resources};
            for(int i=0;i<levels.Length;i++)
            {
                var card=opportunityBoard.Build(new OpportunityModel.Entry(JsonSerializer.SerializeToElement(Card(levels[i],"TEST"+i))),now);
                var stroke=(SolidColorBrush)card.BorderBrush;
                Check(stroke.Color==(Color)ColorConverter.ConvertFromString(edges[i])&&card.BorderThickness==new Thickness(2)&&
                    Math.Abs(card.Padding.Left+card.BorderThickness.Left-6.7)<.001,"rank "+levels[i]+" aligned "+(list?"list":"card"));
                grid.Children.Add(card);
            }
            grid.Measure(new Size(960,double.PositiveInfinity));grid.Arrange(new Rect(0,0,960,grid.DesiredSize.Height));
            Picture(grid,list?"desktop-list":"desktop-cards");
        }
        opportunityBoard.SetListView(false,now);opportunityBoard.ResetIdentity();
        var clock=new ProofClock();
        var inputs=Channel.CreateUnbounded<Func<JsonDocument>>();
        var applied=Channel.CreateUnbounded<bool>();
        var backlog=now;var fresh=now;
        object Row(int n)=>new{id=PublicWebPublisher.Digest("fixture-"+n),groupId=id,senderType="bot",sentAt=n switch{28=>backlog,29=>fresh,_=>stamp.AddSeconds(n)},title="R2｜EXAMPLE"+n+"｜FF｜GT→BY",body="盘口差 +0.12% · 模拟数据",actions=Array.Empty<object>()};
        object? toneData=new{protocol=1,revision=0,tones=(object?)null};
        string State(int count,string pinBody="置顶内容",bool wrong=false)=>JsonSerializer.Serialize(new{
            botTones=toneData,
            cloudMode=true,sourceConnected=true,pushBinding=new{protocol=1,bound=!wrong,canManage=!wrong},
            desktopRules=new{revision=1,messages=new{},cards=new{},desktopEnabled=true,cardsEnabled=true},
            groups=new[]{new{id="oc_synthetic",groupId=id,name="Test"},new{id="oc_synthetic_pin",groupId=pins,name="Pin"}},
            messages=Enumerable.Range(0,count).Select(Row),pinnedGroupId=pins,
            pinned=new{id=PublicWebPublisher.Digest(pinBody),groupId=pins,senderType="bot",title="R1｜EXAMPLE｜FF｜GT→OK",body=pinBody,sentAt=stamp,actions=Array.Empty<object>()},
            opportunities=new{status="connected",receivedAt=now,snapshot=new{sampledAt=now,complete=true,active=levels.Select((n,i)=>Card(n,"TEST"+i))}}});
        var cloud=new CloudMessageSource(interval:TimeSpan.FromMilliseconds(10),pushCode:"12345678",clock:clock,
            cancellableTransport:async (_,ct)=>(await inputs.Reader.ReadAsync(ct))());
        pushBinding=new DesktopPushBinding(Path.Combine(directory,"synthetic-code.dpapi"),(_,_)=>{});
        await pushBinding.ChangeAsync("12345678",_=>Task.CompletedTask);
        SwitchBotProfile("12345678");
        source=cloud;cloud.Activity+=()=>applied.Writer.TryWrite(true);
        EnableOpportunityBoard();Height=580;Width=980;
        store.Start(DateTimeOffset.UtcNow.AddMinutes(-30));Sound.IsChecked=true;
        async Task Send(Func<JsonDocument> next)
        {
            inputs.Writer.TryWrite(next);await applied.Reader.ReadAsync().AsTask().WaitAsync(TimeSpan.FromSeconds(3));
            await ReadAsync();await Layout();
        }
        async Task Tick(long milliseconds){clock.Advance(milliseconds);await ReadAsync();await Layout();}
        var offline=new Func<JsonDocument>(()=>throw new IOException("synthetic"));
        var ok=new Func<JsonDocument>(()=>JsonDocument.Parse(State(28)));
        await Send(offline);
        Check(displayed.Count==0&&SnapshotLabel.Visibility!=Visibility.Visible,"cold offline never displays unverified input");
        await Send(ok);
        Check(displayed.Count==28&&PinnedCard.Content!=null&&opportunityBoard.VisibleCount==7&&soundRequests==0,"initial signed state rendered silently");
        Check(sharedTones?.Revision==0&&await SaveBotTonesAsync(activeBotCode,sharedTones,toneProfile,portable,false)==null&&
              toneProfile.Volume==37&&Sound.IsChecked==false,"unconfirmed code saves locally with independent speaker switch");
        Check(ApplyBotFilters(filtered)&&displayed.Count==1&&PinnedCard.Content==null&&opportunityBoard.VisibleCount==1,"device filters messages, pins and cards");
        opportunityBoard.SetListView(true);
        Check(opportunityBoard.VisibleCount==1,"list obeys the same local filters");
        opportunityBoard.SetListView(false);
        await Layout();Picture(Root,"desktop-filter-applied");
        Check(ApplyBotFilters(BotDisplayFilters.None)&&displayed.Count==28&&PinnedCard.Content!=null&&opportunityBoard.VisibleCount==7&&soundRequests==0,"clearing filters restores original rows without replay");
        toneData=new{protocol=1,revision=1,tones=new{volume=77,picks=new{R1="glass"}}};
        var originalRenderCount=opportunityBoard.RenderCount;
        await Send(ok);
        Check(toneProfile.Volume==77&&toneProfile.Pick("R1")=="glass"&&Sound.IsChecked==false&&
              soundRequests==0&&opportunityBoard.RenderCount==originalRenderCount,"web adoption refreshes tones without changing speaker or redrawing cards");
        toneTestTransport=request=>{
            var json=JsonSerializer.SerializeToElement(request);
            var write=json.GetProperty("request");
            Check(json.GetProperty("op").GetString()=="bot-tones"&&write.GetProperty("revision").GetInt32()==1&&
                write.GetProperty("tones").EnumerateObject().Count()==2,"scoped portable desktop edit");
            return Task.FromResult(JsonSerializer.SerializeToElement(new{protocol=1,revision=2,tones=write.GetProperty("tones")}));
        };
        Check(await SaveBotTonesAsync(activeBotCode,sharedTones,toneProfile,portable,true)==null&&toneProfile.Volume==37&&
            Sound.IsChecked==true&&cloud.CanManage,"desktop saves after adoption without invalidating display");
        await Send(ok);
        Check(toneProfile.Volume==37&&sharedTones?.Revision==2,"late revision cannot undo desktop save");
        toneData=new{protocol=1,revision=3,tones=new{volume=13,picks=new{R1=@"C:\remote.wav"}}};
        await Send(ok);
        Check(toneProfile.Volume==37&&displayed.Count==28,"invalid remote choice cannot affect playback or feed");
        toneData=new{protocol=1,revision=2,tones=new{volume=37,picks=new{R1="desk"}}};
        toneTestTransport=null;
        MessageScroll.ScrollToVerticalOffset(305);await Layout();PauseReading();
        var visible=displayed.First(row=>MessageList.ItemContainerGenerator.ContainerFromItem(row) is FrameworkElement el&&el.TranslatePoint(new(),MessageScroll).Y>0);
        double Position()=>((FrameworkElement)MessageList.ItemContainerGenerator.ContainerFromItem(visible)).TranslatePoint(new(),Root).Y;
        var y=Position();
        await Send(()=>JsonDocument.Parse(State(28,"长置顶\n第二行\n第三行\n第四行")));
        Check(Math.Abs(Position()-y)<2,"pin growth keeps a visible ordinary row");
        var count=opportunityBoard.RenderCount;
        await Send(offline);
        Check(!cloud.CanManage&&!cloud.RulesConnected&&displayed.Count==28&&cloudPhase==CloudPhase.Holding,"transient error holds only the last delivered view");
        await Tick(9999);
        Check(SnapshotLabel.Visibility==Visibility.Collapsed&&displayed.Count==28,"not expired at 9.999 seconds");
        await Tick(1);
        Check(SnapshotLabel.Visibility==Visibility.Visible&&SnapshotLabel.Text.Contains("已过期")&&cloudPhase==CloudPhase.Expired,"expired at ten seconds");
        Check(opportunityBoard.VisibleCount==7&&opportunityBoard.ActiveCount==0&&count==opportunityBoard.RenderCount&&PinnedCard.Content!=null,"cards frozen, pinned history retained, no active quote");
        Picture(Root,"desktop-expired");
        await Send(()=>throw new HttpRequestException("transient",null,HttpStatusCode.ServiceUnavailable));
        await Tick(49999);
        Check(displayed.Count==28&&cloudPhase==CloudPhase.Expired&&soundRequests==0,"retry does not replace the 59.999 second snapshot");
        await Tick(1);
        Check(displayed.Count==0&&opportunityBoard.VisibleCount==0&&PinnedCard.Content==null&&SnapshotLabel.Visibility==Visibility.Collapsed,"sixty seconds removes all stale widgets");
        await Send(ok);
        Check(displayed.Count==28&&opportunityBoard.VisibleCount==7&&soundRequests==0,"valid recovery does not replay existing sounds");
        await Send(offline);await Tick(10001);await Send(ok);
        Check(displayed.Count==28&&soundRequests==0&&cloudPhase==CloudPhase.Live,"short recovery is silent and keeps the layout");
        await Send(offline);backlog=DateTimeOffset.UtcNow;
        await Tick(10001);await Send(()=>JsonDocument.Parse(State(29)));
        Check(displayed.Count==29&&soundRequests==0,"messages collected while offline are shown silently on recovery");
        fresh=DateTimeOffset.UtcNow.AddMilliseconds(100);
        await Send(()=>JsonDocument.Parse(State(30)));
        Check(displayed.Count==30&&soundRequests==1,"first live message after recovery still alerts");
        await Send(()=>JsonDocument.Parse(State(30)));
        Check(soundRequests==1,"repeated fresh state does not trigger the same alert again");
        var narrow=new OpportunityBoard{MaximumColumns=1,Width=320,Height=380};
        var host=new Window{Content=narrow,Width=320,Height=380,WindowStyle=WindowStyle.None,ShowInTaskbar=false,ShowActivated=false,Left=-12000,Top=-12000};
        host.Show();
        try
        {
            narrow.Update(shownCloud!.Opportunities,true,now,true);
            await Layout();
            var viewport=OpportunityBoard.FindScroll(narrow)!;
            viewport.ScrollToVerticalOffset(235);await Layout();
            IEnumerable<FrameworkElement> Presenters(DependencyObject parent)
            {
                for(int i=0;i<VisualTreeHelper.GetChildrenCount(parent);i++)
                {
                    var child=VisualTreeHelper.GetChild(parent,i);
                    if(child is OpportunityPresenter presenter)yield return presenter;
                    else foreach(var item in Presenters(child))yield return item;
                }
            }
            string AssetOf(FrameworkElement el)=>OpportunityModel.Asset(((OpportunityItem)el.DataContext).Entry.Data);
            double CardY(FrameworkElement el)=>el.TranslatePoint(new Point(),viewport).Y;
            var first=Presenters(viewport).First(e=>CardY(e)+e.ActualHeight>1);
            var key=AssetOf(first);var top=CardY(first);
            Check(viewport.VerticalOffset>1,"card fixture is scrolled");
            var next=now.AddSeconds(1);
            var batch=levels.Select((n,i)=>Card(n,"TEST"+i)).Prepend(Card(3,"AAA")).ToArray();
            narrow.Update(JsonSerializer.SerializeToElement(new{status="connected",receivedAt=next,
                snapshot=new{sampledAt=next,complete=true,active=batch}}),true,next,true);
            await Layout();
            Check(narrow.VisibleCount==8&&Math.Abs(CardY(Presenters(viewport).Single(e=>AssetOf(e)==key))-top)<2,"insertion retains the card under review");
        }
        finally{host.Close();}
        await Send(()=>throw new HttpRequestException("rejected",null,HttpStatusCode.Forbidden));
        Check(displayed.Count==0&&opportunityBoard.VisibleCount==0&&PinnedCard.Content==null,"forbidden response revokes immediately");
        await Send(ok);await Send(()=>JsonDocument.Parse(State(28,wrong:true)));
        Check(displayed.Count==0&&PinnedCard.Content==null,"binding mismatch revokes immediately");
        await Send(ok);await Send(()=>JsonDocument.Parse("{}"));
        Check(displayed.Count==0&&opportunityBoard.VisibleCount==0,"invalid state never starts a snapshot");
        await Send(ok);
        cloud.InvalidateRules();await ReadAsync();await Layout();
        Check(displayed.Count==0&&opportunityBoard.VisibleCount==0,"saving rules invalidates old decisions");
        await File.WriteAllTextAsync(Path.Combine(directory,"bot-sync-contract.json"),JsonSerializer.Serialize(new{passed=true,checks,syntheticOnly=true,realCredentialUsed=false}));
    }
}
