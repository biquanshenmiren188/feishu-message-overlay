using System.Globalization;
using System.Text.Json;
using System.Text.RegularExpressions;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Media;
namespace Overlay.App;

internal record OpportunityItem(OpportunityBoard Board,OpportunityModel.Entry Entry,DateTimeOffset Now);
public sealed class OpportunityPresenter : ContentControl
{
    public OpportunityPresenter(){HorizontalContentAlignment=HorizontalAlignment.Stretch;DataContextChanged+=(_,_)=>Content=DataContext is OpportunityItem item?item.Board.Build(item.Entry,item.Now):new TextBlock{Text=DataContext as string??"",TextWrapping=TextWrapping.Wrap,Margin=new Thickness(5)};}
}

// The existing signed cloud response carries this credential-free cache. No new upstream poller.
internal sealed class OpportunityModel
{
    private static long nextContentVersion;
    internal sealed class Entry(JsonElement data) {internal JsonElement Data=data;internal readonly string Content=data.GetRawText();internal readonly long ContentVersion=Interlocked.Increment(ref nextContentVersion);internal DateTimeOffset? Missing;}
    internal readonly Dictionary<string,Entry> Cards=new(StringComparer.Ordinal);
    internal DateTimeOffset Sample=DateTimeOffset.MinValue,Received=DateTimeOffset.MinValue;
    internal bool Connected,Complete;
    internal static JsonElement Get(JsonElement value,string name)=>value.ValueKind==JsonValueKind.Object && value.TryGetProperty(name,out var result)?result:default;
    internal static string Text(JsonElement value,string name)=>Get(value,name) is {ValueKind:JsonValueKind.String} result?(result.GetString()??""):"";
    internal static double? Number(JsonElement value,string name)=>Get(value,name) is {ValueKind:JsonValueKind.Number} result && result.TryGetDouble(out var n)&&double.IsFinite(n)?n:null;
    internal static DateTimeOffset Date(JsonElement value,string name)=>DateTimeOffset.TryParse(Text(value,name),CultureInfo.InvariantCulture,DateTimeStyles.RoundtripKind,out var date)?date:DateTimeOffset.MinValue;
    internal static JsonElement[] Array(JsonElement value,string name,int limit)=>Get(value,name) is {ValueKind:JsonValueKind.Array} result?result.EnumerateArray().Take(limit).ToArray():[];
    internal static bool True(JsonElement value,string name)=>Get(value,name).ValueKind==JsonValueKind.True;
    internal static string Percent(double? n,double divisor=100)=>n is {} value?(value>=0?"+":"")+(value/divisor).ToString("0.00",CultureInfo.InvariantCulture)+"%":"—";
    internal static string Money(double? n)=>n is {} value?(value>=1e9?(value/1e9).ToString("0.00",CultureInfo.InvariantCulture)+"B":value>=1e6?(value/1e6).ToString("0.00",CultureInfo.InvariantCulture)+"M":value>=1e3?(value/1e3).ToString("0.00",CultureInfo.InvariantCulture)+"K":value.ToString("0.00",CultureInfo.InvariantCulture)):"—";
    internal static string Asset(JsonElement data)=>Text(data,"asset").Split(':').LastOrDefault() is {Length:>0} name?name:"未知";
    internal static string? Radar(JsonElement data)=>Uri.TryCreate(Text(data,"radarUrl"),UriKind.Absolute,out var uri)&&uri.Scheme=="https"&&uri.Host=="leida.shenmiren.work"&&uri.IsDefaultPort&&uri.AbsolutePath=="/radar/"&&uri.UserInfo.Length==0?uri.AbsoluteUri:null;
    internal void Ingest(JsonElement? envelope,bool transportHealthy,DateTimeOffset now)
    {
        Connected=false;
        if(envelope is not {} value)return;
        var snapshot=Get(value,"snapshot");var sample=Date(snapshot,"sampledAt");
        Received=Date(value,"receivedAt");Complete=True(snapshot,"complete");
        Connected=transportHealthy&&Text(value,"status")=="connected"&&Received<=now.AddSeconds(30)&&sample<=now.AddSeconds(30)&&now-Received<TimeSpan.FromSeconds(20)&&now-sample<TimeSpan.FromSeconds(20);
        if(sample<=Sample||sample>now.AddSeconds(30)||Get(snapshot,"active").ValueKind!=JsonValueKind.Array)return;
        Sample=sample;var present=new HashSet<string>(StringComparer.Ordinal);
        foreach(var data in Array(snapshot,"active",1000))
        {
            var id=Text(data,"id");if(id.Length is 0 or >512||Date(data,"validUntil")==DateTimeOffset.MinValue)continue;
            var pair=Text(data,"pair");var key=pair.Length>0?pair:id;present.Add(key);
            if(Cards.TryGetValue(key,out var existing)&&existing.Content==data.GetRawText())existing.Missing=null;
            else Cards[key]=new(data.Clone());
        }
        foreach(var retained in Array(snapshot,"retained",1000))
        {
            var data=Get(retained,"card");var id=Text(data,"id");var expired=Date(retained,"expiredAt");
            if(id.Length is 0 or >512||expired==DateTimeOffset.MinValue||Date(data,"validUntil")==DateTimeOffset.MinValue)continue;
            var pair=Text(data,"pair");var key=pair.Length>0?pair:id;if(!present.Add(key))continue;
            if(!Cards.TryGetValue(key,out var existing)||existing.Content!=data.GetRawText())Cards[key]=existing=new(data.Clone());
            existing.Missing=expired;
        }
        if(Complete)foreach(var pair in Cards)if(!present.Contains(pair.Key))pair.Value.Missing??=sample;
        Prune(now);
    }
    internal void Prune(DateTimeOffset now)
    {foreach(var pair in Cards.ToArray())if(now>=Expires(pair.Value).AddSeconds(30))Cards.Remove(pair.Key);}
    internal static DateTimeOffset Expires(Entry entry)=>entry.Missing is {} missing && missing<Date(entry.Data,"validUntil")?missing:Date(entry.Data,"validUntil");
    internal string State(Entry entry,DateTimeOffset now)=>entry.Missing is not null?"已失效":!Connected||now-Received>=TimeSpan.FromSeconds(20)||now-Sample>=TimeSpan.FromSeconds(20)?"待恢复":now<Expires(entry)?"ACTIVE":"待确认";
    internal static string? CopyGcStrategy(JsonElement data)
    {
        var legs=Array(Get(data,"details"),"legs",3);
        var supported=new[]{"binance","bybit","gate","okx","hyperliquid","aster"};
        var strategy=Text(data,"strategy");
        if(strategy is not ("SF" or "FS" or "FF")||legs.Length!=2||legs.Any(l=>Get(l,"spot").ValueKind is not (JsonValueKind.True or JsonValueKind.False))||strategy=="SF"&&Text(legs[0],"exchange")=="hyperliquid")return null;
        // FS borrows on the spot sell leg. Astro accepts cross margin only on ordinary venues.
        // Aster GC supports futures only, never the SF spot buy leg.
        var buyGc=supported.Contains(Text(legs[0],"exchange"))&&!(strategy=="SF"&&Text(legs[0],"exchange")=="aster");
        var sellGc=strategy!="FS"&&supported.Contains(Text(legs[1],"exchange"));
        if(!buyGc&&!sellGc)return null;
        var normal=CopyStrategy(data);if(normal is null)return null;
        var payload=JsonSerializer.Deserialize<Dictionary<string,string>>(normal[(normal.IndexOf('\n')+1)..])!;
        if(buyGc)payload["buyEx"]="gc-"+payload["buyEx"];
        if(sellGc)payload["sellEx"]="gc-"+payload["sellEx"];
        return "ASTRO-QUICK-COPY:\n"+JsonSerializer.Serialize(payload,new JsonSerializerOptions{WriteIndented=true,Encoder=System.Text.Encodings.Web.JavaScriptEncoder.Create(System.Text.Unicode.UnicodeRanges.All)}).Replace("\r\n","\n",StringComparison.Ordinal);
    }
    internal static bool GcBothLegs(JsonElement data)
    {
        var text=CopyGcStrategy(data);if(text is null)return false;
        var p=JsonSerializer.Deserialize<Dictionary<string,string>>(text[(text.IndexOf('\n')+1)..])!;
        return p["buyEx"].StartsWith("gc-",StringComparison.Ordinal)&&p["sellEx"].StartsWith("gc-",StringComparison.Ordinal);
    }
    internal static string? CopyStrategy(JsonElement data)
    {
        var legs=Array(Get(data,"details"),"legs",3);var strategy=Text(data,"strategy");
        if(legs.Length!=2||strategy is not ("SF" or "FS" or "FF" or "SS"))return null;
        var allowed=new[]{"binance","bitget","bybit","gate","okx","aster","hyperliquid"};
        var buy=Text(legs[0],"exchange");var sell=Text(legs[1],"exchange");
        if(!allowed.Contains(buy)||!allowed.Contains(sell)||strategy=="FS"&&sell is "aster" or "hyperliquid")return null;
        if(strategy=="SS"&&buy==sell)return null;
        if(True(legs[0],"spot")!=(strategy is "SF" or "SS")||True(legs[1],"spot")!=(strategy is "FS" or "SS"))return null;
        string Symbol(JsonElement leg){var s=Text(leg,"symbol").ToUpperInvariant();if(Text(leg,"exchange")=="okx"&&!True(leg,"spot")&&Regex.IsMatch(s,"^[\\p{L}\\p{Nd}]+-USDT-SWAP$"))s=s[..^5];s=Regex.Replace(s,"[_/\\-]","");if(Text(leg,"exchange")=="hyperliquid"&&!True(leg,"spot")&&Regex.IsMatch(s,"^[\\p{L}\\p{Nd}]+$")&&!s.EndsWith("USDT",StringComparison.Ordinal))s+="USDT";return s;}
        var a=Symbol(legs[0]);if(a!=Symbol(legs[1])||!Regex.IsMatch(a,"^[\\p{L}\\p{Nd}]+USDT$"))return null;
        var payload=new Dictionary<string,string>{{"type",strategy},{"name",a[..^4]},{"buyEx",buy=="hyperliquid"?"hl":buy},{"sellEx",sell=="hyperliquid"?"hl":sell}};
        if(strategy=="FS")payload["spotMarginType"]="cross";
        return "ASTRO-QUICK-COPY:\n"+JsonSerializer.Serialize(payload,new JsonSerializerOptions{WriteIndented=true,Encoder=System.Text.Encodings.Web.JavaScriptEncoder.Create(System.Text.Unicode.UnicodeRanges.All)}).Replace("\r\n","\n",StringComparison.Ordinal);
    }
}

internal sealed class OpportunityBoard : DockPanel
{
    internal readonly OpportunityModel Model=new();
    internal DesktopRuleDecisions Rules=DesktopRuleDecisions.Empty;
    private Overlay.Core.BotDisplayFilters filters=Overlay.Core.BotDisplayFilters.None;
    internal void SetFilters(Overlay.Core.BotDisplayFilters value)
    {
        if(filters.Same(value))return;
        filters=value;
        lastRender=lastStates=null;
        Render(DateTimeOffset.UtcNow,true);
    }
    private bool MatchesFilters(JsonElement data)
    {
        if(!filters.Active)return true;
        var legs=OpportunityModel.Array(OpportunityModel.Get(data,"details"),"legs",2);
        string ExchangeAt(int i)=>legs.Length>i?OpportunityModel.Text(legs[i],"exchange"):"";
        return filters.MatchesCard(OpportunityModel.Text(data,"asset"),OpportunityModel.Text(data,"strategy"),
            OpportunityModel.Number(OpportunityModel.Get(data,"v2Residual"),"level"),ExchangeAt(0),ExchangeAt(1));
    }
    internal Func<object,Task<JsonElement>>? ManageRules;
    private DateTimeOffset? heldAt;
    private bool expired;
    internal void Hold(DateTimeOffset? at,bool stale)
    {
        if(at==heldAt&&stale==expired)return;
        heldAt=at;expired=stale;
        lastAgeTick=-1;
        if(at is null){lastRender=lastStates=null;return;}
        ActiveCount=0;
        UpdateToolbar();
        heading.ToolTip=$"上次校验 {at.Value.ToOffset(TimeSpan.FromHours(8)):HH:mm:ss} UTC+8";
        foreach(var item in ages)
            if(item.Label.TryGetTarget(out var label))
            {
                label.Text=StatusText(item.Entry,at.Value);
                label.Foreground=Brush("#985300");
            }
    }
    internal void ResetIdentity()
    {
        heldAt=null;expired=false;
        Model.Cards.Clear();Model.Sample=DateTimeOffset.MinValue;Model.Received=DateTimeOffset.MinValue;Model.Connected=false;Model.Complete=false;
        Rules=DesktopRuleDecisions.Empty;ManageRules=null;lastRender=null;lastStates=null;lastValues=DateTimeOffset.MinValue;ages.Clear();cards.ItemsSource=System.Array.Empty<object>();ActiveCount=0;VisibleCount=0;BlockedCount=0;IsShowingBlocked=false;
        UpdateToolbar();
    }
    private readonly TextBlock heading=Label("0 ACTIVE",11,true);
    private readonly Button cardMode=ToolbarButton("卡片"),listMode=ToolbarButton("列表"),blockedMode=ToolbarButton("已屏蔽 0");
    private const int ToolbarHeight=27;
    private readonly ListBox cards=new(){BorderThickness=new Thickness(0),Background=Brushes.Transparent,HorizontalContentAlignment=HorizontalAlignment.Stretch};
    private string? lastRender;
    private string? lastStates;
    private DateTimeOffset lastValues;
    private long lastAgeTick=-1;
    private readonly List<(WeakReference<TextBlock> Label,OpportunityModel.Entry Entry)> ages=[];
    internal int RenderCount{get;private set;}
    internal int ActiveCount{get;private set;}
    internal int VisibleCount{get;private set;}
    internal int BlockedCount{get;private set;}
    internal bool IsSSZone{get;private set;}
    internal bool IsListView{get;private set;}
    internal bool IsShowingBlocked{get;private set;}
    internal event Action? ListViewChanged;
    internal void SetZone(bool ss,DateTimeOffset? now=null)
    {
        if(IsSSZone==ss)return;
        IsSSZone=ss;IsShowingBlocked=false;
        Render(now??DateTimeOffset.UtcNow,true,true);
    }
    internal void SetListView(bool list,DateTimeOffset? now=null)
    {
        if(IsListView==list)return;
        IsListView=list;Render(now??DateTimeOffset.UtcNow,true,true);ListViewChanged?.Invoke();
    }
    private static Button ToolbarButton(string caption)=>new(){Content=caption,FontSize=11,MinHeight=21,Height=21,Padding=new Thickness(6,0,6,0),Margin=new Thickness(1,0,1,0)};
    private static readonly Brush SelectedModeInk=Brush("#125DAC"),OtherModeInk=Brush("#465666");
    private void UpdateToolbar()
    {
        heading.Text=expired?$"已过期 · {heldAt?.ToOffset(TimeSpan.FromHours(8)):HH:mm:ss}":heldAt is not null?"重新校验中":(IsSSZone?"SS 现货":"常规")+" · "+ActiveCount+" ACTIVE";
        cardMode.IsEnabled=IsListView;listMode.IsEnabled=!IsListView;
        cardMode.FontWeight=IsListView?FontWeights.Normal:FontWeights.Bold;cardMode.Foreground=IsListView?OtherModeInk:SelectedModeInk;
        listMode.FontWeight=IsListView?FontWeights.Bold:FontWeights.Normal;listMode.Foreground=IsListView?SelectedModeInk:OtherModeInk;
        blockedMode.Content=IsShowingBlocked?"返回卡片":"已屏蔽 "+BlockedCount;
        blockedMode.IsEnabled=IsShowingBlocked||BlockedCount>0;
        blockedMode.ToolTip=IsShowingBlocked?"返回本区可见卡片":"查看本区被当前卡片规则屏蔽的快照";
    }
    internal double CardViewportHeight=>Math.Max(0,ActualHeight-ToolbarHeight);
    internal int MaximumColumns{get;set;}=1;
    internal int ColumnCount{get;private set;}=1;
    internal double SingleColumnHeight{get;private set;}
    internal event Action? ContentHeightChanged;
    internal void ReportSingleColumnHeight(double height)
    {
        height+=ToolbarHeight;
        if(Math.Abs(height-SingleColumnHeight)<.5)return;
        SingleColumnHeight=height;
        Dispatcher.BeginInvoke(new Action(()=>ContentHeightChanged?.Invoke()));
    }
    internal event Action<int>? ColumnsChanged;
    internal void ReportColumns(int count)
    {
        if(count==ColumnCount)return;
        ColumnCount=count;
        Dispatcher.BeginInvoke(new Action(()=>ColumnsChanged?.Invoke(ColumnCount)));
    }
    internal void RefreshColumnLayout()=>FindColumns(cards)?.InvalidateMeasure();
    private static OpportunityColumnsPanel? FindColumns(DependencyObject parent)
    {
        if(parent is OpportunityColumnsPanel panel)return panel;
        for(var i=0;i<VisualTreeHelper.GetChildrenCount(parent);i++)if(FindColumns(VisualTreeHelper.GetChild(parent,i)) is {} found)return found;
        return null;
    }
    internal OpportunityBoard()
    {
        cards.PreviewMouseWheel+=(_,_)=>scrollGesture++;
        cards.PreviewKeyDown+=(_,_)=>scrollGesture++;
        cards.PreviewTouchDown+=(_,_)=>scrollGesture++;
        Margin=new Thickness(0);LastChildFill=true;
        var toolbar=new DockPanel{Height=ToolbarHeight,Background=Brush("#F6F8FA"),LastChildFill=false};
        heading.Margin=new Thickness(5,0,5,0);heading.VerticalAlignment=VerticalAlignment.Center;toolbar.Children.Add(heading);
        toolbar.Children.Add(cardMode);toolbar.Children.Add(listMode);SetDock(blockedMode,Dock.Right);toolbar.Children.Add(blockedMode);
        cardMode.Click+=(_,_)=>SetListView(false);listMode.Click+=(_,_)=>SetListView(true);
        blockedMode.Click+=(_,_)=>{IsShowingBlocked=!IsShowingBlocked;Render(DateTimeOffset.UtcNow,true,true);};
        SetDock(toolbar,Dock.Top);Children.Add(toolbar);UpdateToolbar();
        ScrollViewer.SetHorizontalScrollBarVisibility(cards,ScrollBarVisibility.Disabled);
        ScrollViewer.SetVerticalScrollBarVisibility(cards,ScrollBarVisibility.Hidden);
        ScrollViewer.SetCanContentScroll(cards,false);VirtualizingPanel.SetIsVirtualizing(cards,false);
        cards.ItemsPanel=new ItemsPanelTemplate(new FrameworkElementFactory(typeof(OpportunityColumnsPanel)));
        SizeChanged+=(_,_)=>RefreshColumnLayout();
        var factory=new FrameworkElementFactory(typeof(OpportunityPresenter));cards.ItemTemplate=new DataTemplate{VisualTree=factory};
        cards.Padding=new Thickness(0);
        // The default ListBox template adds a one-pixel ScrollViewer margin.
        var viewport=new FrameworkElementFactory(typeof(ScrollViewer));viewport.SetValue(ScrollViewer.CanContentScrollProperty,false);viewport.SetValue(ScrollViewer.VerticalScrollBarVisibilityProperty,ScrollBarVisibility.Hidden);viewport.SetValue(ScrollViewer.HorizontalScrollBarVisibilityProperty,ScrollBarVisibility.Disabled);viewport.SetValue(Control.PaddingProperty,new Thickness(0));viewport.SetValue(FrameworkElement.MarginProperty,new Thickness(0));viewport.AppendChild(new FrameworkElementFactory(typeof(ItemsPresenter)));cards.Template=new ControlTemplate(typeof(ListBox)){VisualTree=viewport};
        var style=new Style(typeof(ListBoxItem));style.Setters.Add(new Setter(Control.HorizontalContentAlignmentProperty,HorizontalAlignment.Stretch));style.Setters.Add(new Setter(Control.PaddingProperty,new Thickness(0)));style.Setters.Add(new Setter(FrameworkElement.MarginProperty,new Thickness(0)));style.Setters.Add(new Setter(Control.BorderThicknessProperty,new Thickness(0)));style.Setters.Add(new Setter(Control.FocusableProperty,false));style.Setters.Add(new Setter(FrameworkElement.FocusVisualStyleProperty,null));
        var presenter=new FrameworkElementFactory(typeof(ContentPresenter));
        style.Setters.Add(new Setter(Control.TemplateProperty,new ControlTemplate(typeof(ListBoxItem)){VisualTree=presenter}));cards.ItemContainerStyle=style;
        Children.Add(cards);
    }
    private static Brush Brush(string hex)=>new SolidColorBrush((Color)ColorConverter.ConvertFromString(hex));
    private static TextBlock Label(string text,double size=12,bool bold=false,string color="#263238")=>new(){Text=text,TextWrapping=TextWrapping.Wrap,FontSize=size,FontWeight=bold?FontWeights.SemiBold:FontWeights.Normal,Foreground=Brush(color),Margin=new Thickness(1,1,1,1)};
    private static Border Box(UIElement child,string background="#F8FAFB")=>new(){Child=child,Background=Brush(background),BorderBrush=Brush("#DCE3EA"),BorderThickness=new Thickness(.6),CornerRadius=new CornerRadius(4),Padding=new Thickness(7),Margin=new Thickness(0,0,0,7)};
    internal void Update(JsonElement? envelope,bool healthy,DateTimeOffset now,bool visible)
    {
        if(heldAt.HasValue)return;
        Model.Ingest(envelope,healthy,now);
        Render(now,visible);
    }
    private void Render(DateTimeOffset now,bool visible,bool resetScroll=false)
    {
        if(heldAt is {} frozen)now=frozen;else Model.Prune(now);
        var zone=Model.Cards.Values.Where(c=>string.Equals(OpportunityModel.Text(c.Data,"strategy").Trim(),"SS",StringComparison.OrdinalIgnoreCase)==IsSSZone&&MatchesFilters(c.Data)).ToArray();
        bool Allowed(OpportunityModel.Entry c)=>Rules.ShowCard(OpportunityModel.Text(c.Data,"pair") is {Length:>0} pair?pair:OpportunityModel.Text(c.Data,"id"));
        ActiveCount=heldAt.HasValue?0:zone.Count(c=>Allowed(c)&&Model.State(c,now)=="ACTIVE");
        var canReview=Rules!=DesktopRuleDecisions.Blocked&&Rules!=DesktopRuleDecisions.Empty;
        BlockedCount=canReview?zone.Count(c=>!Allowed(c)):0;
        if(!canReview)IsShowingBlocked=false;
        if(!visible)return;
        // Values are committed at most once per ten seconds; expiry/connection changes remain immediate.
        var ordered=zone.Where(c=>Allowed(c)!=IsShowingBlocked).OrderBy(c=>OpportunityModel.Asset(c.Data),StringComparer.Ordinal).ThenByDescending(c=>OpportunityModel.Number(OpportunityModel.Get(c.Data,"v2Residual"),"level")??-1).ToArray();
        var states=JsonSerializer.Serialize(ordered.Select(c=>new{id=OpportunityModel.Text(c.Data,"id"),state=Model.State(c,now),transfers=Transfers(OpportunityModel.Array(OpportunityModel.Get(c.Data,"details"),"legs",2),OpportunityModel.Array(OpportunityModel.Get(c.Data,"details"),"transferWallets",20),now)}));
        var empty=IsShowingBlocked?"本区暂无已屏蔽卡片":
            Rules==DesktopRuleDecisions.Blocked?"正在核验卡片规则":
            !Rules.CardsEnabled?"行情卡片接收已关闭":
            BlockedCount>0?"本区卡片均已屏蔽":
            !Model.Connected?"正在连接卡片数据源":
            filters.Active?"本区暂无符合筛选的卡片":IsSSZone?"SS 专区暂无机会":"常规区暂无机会";
        states+=$"|{IsSSZone}|{IsListView}|{IsShowingBlocked}|{ManageRules is not null}|"+(ordered.Length==0?empty:"");
        var signature=string.Join(',',ordered.Select(c=>c.ContentVersion))+states;
        UpdateToolbar();
        heading.ToolTip=Model.Connected?$"同步中 · {Model.Sample.ToOffset(TimeSpan.FromHours(8)):HH:mm:ss} UTC+8"+(Model.Complete?"":" · 数据暂不完整"):"正在连接卡片数据源 · 旧数据不计入活跃机会";
        // Update the age label alone; do not rebuild card controls just because time passed.
        var ageTick=now.ToUnixTimeSeconds()/10;
        if(ageTick!=lastAgeTick)
        {
            lastAgeTick=ageTick;
            for(var i=ages.Count-1;i>=0;i--)
                if(ages[i].Label.TryGetTarget(out var label))label.Text=StatusText(ages[i].Entry,now);
                else ages.RemoveAt(i);
        }
        if(signature==lastRender||(states==lastStates&&now-lastValues<TimeSpan.FromSeconds(10)))return;
        lastRender=signature;lastStates=states;lastValues=now;VisibleCount=ordered.Length;RenderCount++;ages.Clear();
        var scroller=FindScroll(cards);var offset=resetScroll?0:scroller?.VerticalOffset??0;
        var anchor=offset>1&&scroller is not null?FirstVisible(scroller):null;
        cards.ItemsSource=ordered.Length>0?ordered.Select(entry=>(object)new OpportunityItem(this,entry,now)).ToArray():new object[]{empty};
        var revision=RenderCount;
        var gesture=scrollGesture;
        if(scroller is not null)Dispatcher.BeginInvoke(System.Windows.Threading.DispatcherPriority.Loaded,new Action(()=>
        {
            if(RenderCount!=revision||scrollGesture!=gesture)return;
            if(anchor is {} saved)
            {
                var kept=cards.Items.OfType<OpportunityItem>().FirstOrDefault(item=>CardKey(item)==saved.key);
                if(kept is not null&&cards.ItemContainerGenerator.ContainerFromItem(kept) is FrameworkElement el)
                    offset=scroller.VerticalOffset+el.TranslatePoint(new Point(),scroller).Y-saved.y;
            }
            scroller.ScrollToVerticalOffset(Math.Max(0,offset));
        }));
    }
    private int scrollGesture;
    private static string CardKey(OpportunityItem item)=>OpportunityModel.Text(item.Entry.Data,"pair") is {Length:>0} pair?pair:OpportunityModel.Text(item.Entry.Data,"id");
    private (string key,double y)? FirstVisible(ScrollViewer viewport)
    {
        foreach(var item in cards.Items.OfType<OpportunityItem>())
            if(cards.ItemContainerGenerator.ContainerFromItem(item) is FrameworkElement el)
            {
                var y=el.TranslatePoint(new Point(),viewport).Y;
                if(y+el.ActualHeight>1&&y<viewport.ViewportHeight)return (CardKey(item),y);
            }
        return null;
    }
    private string StatusText(OpportunityModel.Entry entry,DateTimeOffset now)
    {
        if(heldAt.HasValue)return expired?"已过期 · 快照":"待复核";
        var state=Model.State(entry,now);var data=entry.Data;
        if(IsShowingBlocked)return state=="ACTIVE"?"已屏蔽 · 快照":"已屏蔽 · "+state;
        var age=Math.Max(0,(int)(now-OpportunityModel.Date(data,"enteredAt")).TotalSeconds);
        return (state=="ACTIVE"?"● ACTIVE "+age+"s":state)+" · "+(OpportunityModel.Text(data,"trigger")=="v2_price_window"?"V2收敛":OpportunityModel.Text(data,"trigger"));
    }
    internal static ScrollViewer? FindScroll(DependencyObject parent)
    {
        if(parent is ScrollViewer viewer)return viewer;
        for(var i=0;i<VisualTreeHelper.GetChildrenCount(parent);i++)if(FindScroll(VisualTreeHelper.GetChild(parent,i)) is {} child)return child;
        return null;
    }
    internal Border Build(OpportunityModel.Entry entry,DateTimeOffset now)
    {
        var data=entry.Data;var detail=OpportunityModel.Get(data,"details");var residual=OpportunityModel.Get(data,"v2Residual");var level=OpportunityModel.Number(residual,"level");var state=Model.State(entry,now);
        var (rank,rankText)=SignalBands.Colors(level);
        var stack=new StackPanel();
        var title=new Grid{Margin=new Thickness(0,0,0,3)};title.ColumnDefinitions.Add(new());title.ColumnDefinitions.Add(new(){Width=GridLength.Auto});title.ColumnDefinitions.Add(new(){Width=GridLength.Auto});
        var name=Label("",13,true);name.Inlines.Add(new System.Windows.Documents.Run(OpportunityModel.Asset(data)));var strategyBadge=new Border{Child=Label(OpportunityModel.Text(data,"strategy"),8,color:"#476371"),Background=Brush("#E9EDEB"),Margin=new Thickness(3,0,0,0),Padding=new Thickness(1),VerticalAlignment=VerticalAlignment.Center};name.Inlines.Add(new System.Windows.Documents.InlineUIContainer(strategyBadge){BaselineAlignment=BaselineAlignment.Center});title.Children.Add(name);
        var status=Label(StatusText(entry,now),8,true,state=="ACTIVE"&&!IsShowingBlocked?"#28765B":"#A16910");ages.Add((new(status),entry));status.VerticalAlignment=VerticalAlignment.Center;status.Margin=new Thickness(3,0,4,0);Grid.SetColumn(status,1);title.Children.Add(status);
        var badge=new Border{Child=Label($"R{(level?.ToString(CultureInfo.InvariantCulture)??"—")} {OpportunityModel.Percent(OpportunityModel.Number(residual,"bps"))}",10,true,rankText),Background=Brush("#F7F9FB"),BorderBrush=Brush(rankText),BorderThickness=new Thickness(.7),CornerRadius=new CornerRadius(4),Padding=new Thickness(3,1,3,1)};Grid.SetColumn(badge,2);title.Children.Add(badge);stack.Children.Add(title);
        var legs=OpportunityModel.Array(detail,"legs",2);
        if(IsListView)BuildListFigures(stack,legs,detail);
        else AddCardFigures(stack,legs,detail);
        AddDetailsAndActions(stack,data,detail,legs,now);
        var rankColor=(Color)ColorConverter.ConvertFromString(rank);
        byte Wash(byte channel)=>(byte)Math.Round(channel*.04+255*.96);
        var result=Box(stack);result.Background=new SolidColorBrush(Color.FromRgb(Wash(rankColor.R),Wash(rankColor.G),Wash(rankColor.B)));
        result.Margin=new Thickness(0);result.CornerRadius=new CornerRadius(0);
        // Move the second stroke inside the existing padding on all four edges.
        var inset=IsListView ? .7 : 2.7;
        result.Padding=new Thickness(4.7,inset,4.7,inset);
        result.BorderBrush=badge.BorderBrush=Brush(rank);result.BorderThickness=new Thickness(2);
        result.ToolTip=$"进入：{OpportunityModel.Date(data,"enteredAt").ToOffset(TimeSpan.FromHours(8)):yyyy-MM-dd HH:mm:ss} UTC+8\n更新：{OpportunityModel.Date(data,"updatedAt").ToOffset(TimeSpan.FromHours(8)):HH:mm:ss} UTC+8";return result;
    }
    private static readonly string[] MetricNames=["净收益均值","盘口差均值","盘口差 P75","指数差均值"];
    private static readonly string[] MetricKeys=["netBps","marketBps","p75Bps","indexBps"];
    private static string MetricValue(JsonElement detail,int index)
    {
        var value=OpportunityModel.Percent(OpportunityModel.Number(detail,MetricKeys[index]));
        return index==0?value.TrimStart('+'):value;
    }
    private static void BuildListFigures(StackPanel stack,JsonElement[] legs,JsonElement detail)
    {
        for(var i=0;i<legs.Length;i++)
        {
            var leg=legs[i];
            var spot=OpportunityModel.True(leg,"spot");
            var venue=(i==0?"买 ":"卖 ")+Exchange(leg)+(spot?" 现货":" 永续");
            if(!spot)
            {
                var hours=OpportunityModel.Number(leg,"hours");
                venue+=" "+OpportunityModel.Percent(OpportunityModel.Number(leg,"rate"),.01)+(hours is {} h?$" {h}h":"");
            }
            var stats="24H "+OpportunityModel.Money(OpportunityModel.Number(leg,"volume"));
            if(!spot)stats+="  OI "+OpportunityModel.Money(OpportunityModel.Number(leg,"oi"));
            var row=new Grid();
            row.ColumnDefinitions.Add(new());row.ColumnDefinitions.Add(new(){Width=GridLength.Auto});
            row.Children.Add(Label(venue,10,true));var values=Label(stats,9,color:"#536977");values.VerticalAlignment=VerticalAlignment.Center;
            Grid.SetColumn(values,1);row.Children.Add(values);stack.Children.Add(row);
        }
        var metrics=new Grid{Margin=new Thickness(0,2,0,2)};
        metrics.ColumnDefinitions.Add(new());metrics.ColumnDefinitions.Add(new());
        metrics.RowDefinitions.Add(new(){Height=GridLength.Auto});metrics.RowDefinitions.Add(new(){Height=GridLength.Auto});
        for(var i=0;i<MetricKeys.Length;i++)
        {
            var value=Label(MetricNames[i]+"  "+MetricValue(detail,i),10);
            Grid.SetRow(value,i/2);Grid.SetColumn(value,i%2);metrics.Children.Add(value);
        }
        stack.Children.Add(metrics);
    }
    private static void AddCardFigures(StackPanel stack,JsonElement[] legs,JsonElement detail)
    {
        var legGrid=new Grid{Margin=new Thickness(0,0,0,4),MinHeight=44};legGrid.ColumnDefinitions.Add(new());legGrid.ColumnDefinitions.Add(new());
        for(var i=0;i<legs.Length;i++)
        {
            var leg=legs[i];var spot=OpportunityModel.True(leg,"spot");var panel=new Grid{Margin=new Thickness(i==0?0:5,0,i==0?5:0,0)};panel.ColumnDefinitions.Add(new());panel.ColumnDefinitions.Add(new(){Width=GridLength.Auto});
            var main=new StackPanel();main.Children.Add(Label((i==0?"买 ":"卖 ")+Exchange(leg)+(spot?" 现货":" 永续"),11,true));
            if(!spot){var rate=new WrapPanel{Orientation=Orientation.Horizontal};var number=Label(OpportunityModel.Percent(OpportunityModel.Number(leg,"rate"),.01),15,true);number.FontFamily=new FontFamily("Consolas");rate.Children.Add(number);var hours=OpportunityModel.Number(leg,"hours");var cycle=hours==1?("#9A3900","#FFF0E1","#D06A15"):hours==8?("#155CAD","#E7F1FF","#4383C5"):hours is >0?("#7031A7","#F1E8FF","#9A62C8"):("#657B89","#00FFFFFF","#DCE3E8");rate.Children.Add(new Border{Child=Label(OpportunityModel.Number(leg,"hours") is {} h?$"{h}h":"—",11,color:cycle.Item1),BorderBrush=Brush(cycle.Item3),BorderThickness=new Thickness(.7),CornerRadius=new CornerRadius(2),Background=Brush(cycle.Item2),Padding=new Thickness(2,0,2,0),Margin=new Thickness(3,2,0,2),VerticalAlignment=VerticalAlignment.Center});main.Children.Add(rate);}panel.Children.Add(main);
            var stats=new StackPanel{Margin=new Thickness(2,1,0,0)};
            foreach(var metric in spot?new[]{("24H","volume")}:new[]{("24H","volume"),("OI","oi")}){var caption=Label(metric.Item1,8,color:"#747570");caption.TextAlignment=TextAlignment.Right;caption.Margin=new Thickness(0);stats.Children.Add(caption);var value=Label(OpportunityModel.Money(OpportunityModel.Number(leg,metric.Item2)),9);value.FontFamily=new FontFamily("Consolas");value.TextAlignment=TextAlignment.Right;value.Margin=new Thickness(0);stats.Children.Add(value);}Grid.SetColumn(stats,1);panel.Children.Add(stats);Grid.SetColumn(panel,i);legGrid.Children.Add(panel);
        }stack.Children.Add(legGrid);
        var metrics=new Grid{Margin=new Thickness(0,0,0,4)};for(var i=0;i<4;i++)metrics.ColumnDefinitions.Add(new());
        for(var i=0;i<MetricKeys.Length;i++){var column=new StackPanel();var caption=Label(MetricNames[i],10,color:"#536977");caption.TextAlignment=TextAlignment.Center;column.Children.Add(caption);var value=Label(MetricValue(detail,i),12,true);value.TextAlignment=TextAlignment.Center;value.FontFamily=new FontFamily("Consolas");column.Children.Add(value);var cell=new Border{Child=column,BorderBrush=Brush("#DCE3EA"),BorderThickness=new Thickness(.4),Background=Brushes.White,Padding=new Thickness(1,2,1,2)};Grid.SetColumn(cell,i);metrics.Children.Add(cell);}stack.Children.Add(metrics);
    }
    private void AddDetailsAndActions(StackPanel stack,JsonElement data,JsonElement detail,JsonElement[] legs,DateTimeOffset now)
    {
        var warnings=new List<string>();foreach(var news in OpportunityModel.Array(detail,"newsWarnings",20)){var text=OpportunityModel.Text(news,"summary");if(text.Length>0)warnings.Add(OpportunityModel.Text(news,"exchange").ToUpperInvariant()+" "+text+(OpportunityModel.Text(news,"status")=="postponed"?"（已延期，时间未定）":OpportunityModel.Text(news,"status")=="uncertain"?"（待确认）":""));}
        if(legs.Length==2&&!OpportunityModel.True(legs[0],"spot")&&!OpportunityModel.True(legs[1],"spot")&&OpportunityModel.Number(legs[0],"hours") is >0 and var h0&&OpportunityModel.Number(legs[1],"hours") is >0 and var h1&&h0!=h1)warnings.Add($"周期 {h0}h/{h1}h");
        if(legs.Any(l=>OpportunityModel.Text(l,"exchange")=="bybit"&&!OpportunityModel.True(l,"spot")&&OpportunityModel.Number(l,"hours")==1))warnings.Add("Bybit 1h 计算不同");
        if(warnings.Count>0)stack.Children.Add(new Border{Child=Label("⚠ "+string.Join(" · ",warnings),10,true,"#BA2948"),Background=Brush("#FFF0F4"),Padding=new Thickness(5,1,5,1),Margin=new Thickness(0,0,0,4),BorderBrush=Brush("#E0294A"),BorderThickness=new Thickness(2,0,0,0)});
        var transfers=Transfers(legs,OpportunityModel.Array(detail,"transferWallets",20),now);
        if(IsListView)
        {
            foreach(var row in transfers)stack.Children.Add(Label("充/提 "+row,9,color:"#536977"));
        }
        else AddTransferTable(stack,transfers);
        AddActions(stack,data);
    }
    private static void AddTransferTable(StackPanel stack,string[] transfers)
    {
        var transferHeading=new WrapPanel{Orientation=Orientation.Horizontal};transferHeading.Children.Add(Label("现货充提",12,true,"#476371"));transferHeading.Children.Add(Label(" 充 / 提 · ✓开 ×关 ?未知 —无数据",8,color:"#647E8D"));stack.Children.Add(transferHeading);
        var rows=transfers.Select(t=>t.Split("   ",2)).ToArray();var chains=rows.SelectMany(r=>r.Length<2?[]:r[1].Split('；').Select(c=>c.Split("   ",2)).Where(c=>c.Length==2).Select(c=>c[0])).Distinct().ToArray();if(chains.Length==0)chains=["状态"];
        var table=new Grid{Margin=new Thickness(0,0,0,4)};table.ColumnDefinitions.Add(new(){Width=new GridLength(66)});foreach(var chain in chains)table.ColumnDefinitions.Add(new());for(var i=0;i<=rows.Length;i++)table.RowDefinitions.Add(new(){Height=GridLength.Auto});
        void Cell(UIElement child,int row,int col){var box=new Border{Child=child,BorderBrush=Brush("#DCE3EA"),BorderThickness=new Thickness(.4),Padding=new Thickness(2,1,2,1),Background=Brush(row==0?"#F5F7F9":"#FDFEFE"),MinHeight=18};Grid.SetRow(box,row);Grid.SetColumn(box,col);table.Children.Add(box);}
        TextBlock Center(string text,bool bold=false,string color="#263238"){var t=Label(text,9,bold,color);t.TextAlignment=TextAlignment.Center;t.Margin=new Thickness(0,1,0,1);return t;}
        Cell(Center("链",false,"#536977"),0,0);for(var j=0;j<chains.Length;j++)Cell(Center(chains[j],false,"#536977"),0,j+1);
        for(var i=0;i<rows.Length;i++){Cell(Center(rows[i][0],true),i+1,0);var body=rows[i].ElementAtOrDefault(1)??"";for(var j=0;j<chains.Length;j++){var clause=body.Split('；').FirstOrDefault(c=>c.StartsWith(chains[j]+"   ",StringComparison.Ordinal));var statusText=clause is not null?clause.Split("   ",2)[1]:body.Contains("无现货",StringComparison.Ordinal)?"— / —":"? / ?";var pair=statusText.Split('/');var pairGrid=new Grid();pairGrid.ColumnDefinitions.Add(new());pairGrid.ColumnDefinitions.Add(new());for(var k=0;k<2;k++){var token=(pair.ElementAtOrDefault(k)??"?").Trim().Split(' ')[0];var label=Center(token,true,token=="?"?"#896925":token=="✓"?"#286E72":"#5E6664");Grid.SetColumn(label,k);pairGrid.Children.Add(label);}Cell(pairGrid,i+1,j+1);}}stack.Children.Add(table);
    }
    private void AddActions(StackPanel stack,JsonElement data)
    {
        Button FooterButton(string text)=>new(){Content=text,Padding=new Thickness(7,2,7,2),Margin=new Thickness(0,0,6,IsListView?1:6),FontSize=10,MinHeight=20,Height=20,VerticalAlignment=VerticalAlignment.Top,Background=Brushes.White,BorderBrush=Brush("#DCE3EA"),HorizontalAlignment=HorizontalAlignment.Left};
        var footer=new DockPanel{Margin=new Thickness(0,2,0,0)};var copy=FooterButton("复制");
        copy.Click+=(_,_)=>{try{Clipboard.SetText(OpportunityModel.CopyStrategy(data)??string.Join('\n',VisibleText(stack))+"\n"+OpportunityModel.Radar(data));copy.Content="已复制";}catch{copy.Content="复制失败，请重试";}};
        SetDock(copy,Dock.Left);footer.Children.Add(copy);
        if(OpportunityModel.CopyGcStrategy(data) is {} gcPayload){var gc=FooterButton("复制 GC");if(OpportunityModel.GcBothLegs(data)){
            gc.BorderBrush=Brush("#008B6B");gc.BorderThickness=new Thickness(3);gc.Foreground=Brush("#007453");gc.Padding=new Thickness(7,0,7,0);
            // The window's implicit button template does not render BorderBrush.
            // Give this action its own template so the visible border follows the button.
            var outline=new FrameworkElementFactory(typeof(Border));outline.Name="GcOutline";
            outline.SetValue(Border.BackgroundProperty,Brush("#F0F0F0"));outline.SetValue(Border.CornerRadiusProperty,new CornerRadius(4));
            outline.SetBinding(Border.BorderBrushProperty,new System.Windows.Data.Binding("BorderBrush"){RelativeSource=System.Windows.Data.RelativeSource.TemplatedParent});
            outline.SetBinding(Border.BorderThicknessProperty,new System.Windows.Data.Binding("BorderThickness"){RelativeSource=System.Windows.Data.RelativeSource.TemplatedParent});
            outline.SetBinding(Border.PaddingProperty,new System.Windows.Data.Binding("Padding"){RelativeSource=System.Windows.Data.RelativeSource.TemplatedParent});
            var content=new FrameworkElementFactory(typeof(TextBlock));content.SetBinding(TextBlock.TextProperty,new System.Windows.Data.Binding("Content"){RelativeSource=System.Windows.Data.RelativeSource.TemplatedParent});content.SetBinding(TextBlock.ForegroundProperty,new System.Windows.Data.Binding("Foreground"){RelativeSource=System.Windows.Data.RelativeSource.TemplatedParent});content.SetValue(FrameworkElement.HorizontalAlignmentProperty,HorizontalAlignment.Center);content.SetValue(FrameworkElement.VerticalAlignmentProperty,VerticalAlignment.Center);outline.AppendChild(content);
            gc.Template=new ControlTemplate(typeof(Button)){VisualTree=outline};
        }gc.ToolTip="复制 Gate Crossex 代码";gc.Click+=(_,_)=>{try{Clipboard.SetText(gcPayload);gc.Content="GC 已复制";}catch{gc.Content="复制失败";}};SetDock(gc,Dock.Left);footer.Children.Add(gc);}
        var manage=FooterButton("管理");manage.IsEnabled=ManageRules is not null;manage.ToolTip=ManageRules is null?"请先在设置中绑定自己的推送码，并等待规则连接成功。":"在软件内设置此币种规则，保存后生效";
        manage.Click+=(_,_)=>{if(ManageRules is not {} send)return;var owner=Window.GetWindow(this);var dialog=new CoinRulesWindow(OpportunityModel.Asset(data),send){Owner=owner,Topmost=owner?.Topmost==true};dialog.ShowDialog();};SetDock(manage,Dock.Left);footer.Children.Add(manage);
        if(OpportunityModel.Radar(data) is {} url){var button=FooterButton("雷达 ↗");button.HorizontalAlignment=HorizontalAlignment.Right;button.Click+=(_,_)=>MessageText.Open(url);footer.Children.Add(button);}stack.Children.Add(footer);
    }
    private static string Exchange(JsonElement leg)=>OpportunityModel.Text(leg,"exchange")=="hyperliquid"?"HL":OpportunityModel.Text(leg,"exchange").ToUpperInvariant();
    private static IEnumerable<string> VisibleText(DependencyObject parent)
    {
        if(parent is TextBlock block){yield return block.Text;yield break;}
        for(var i=0;i<VisualTreeHelper.GetChildrenCount(parent);i++)foreach(var text in VisibleText(VisualTreeHelper.GetChild(parent,i)))yield return text;
    }
    internal static string[] Transfers(JsonElement[] legs,JsonElement[] wallets,DateTimeOffset now)
    {
        var rows=new List<string>();
        foreach(var leg in legs)
        {
            var symbol=OpportunityModel.Text(leg,"symbol").ToUpperInvariant();var match=Regex.Match(symbol,@"^([\p{L}\p{N}_]{1,40})(?:/|_)?USDT$");var coin=match.Success?match.Groups[1].Value.TrimEnd('_'):"";
            var wallet=wallets.FirstOrDefault(w=>OpportunityModel.Text(w,"key")==OpportunityModel.Text(leg,"exchange")+":"+coin);var text=OpportunityModel.Text(wallet,"text");var checkedAt=OpportunityModel.Date(wallet,"checkedAt");var expires=OpportunityModel.Date(wallet,"expiresAt");
            var valid=coin.Length>0&&OpportunityModel.Get(wallet,"refreshFailed").ValueKind==JsonValueKind.False&&checkedAt<=now.AddSeconds(30)&&checkedAt!=DateTimeOffset.MinValue&&expires>now;
            var noSpot=valid&&!OpportunityModel.True(leg,"spot")&&expires-checkedAt<=TimeSpan.FromMilliseconds(7200001)&&Regex.IsMatch(text,"[｜|]无现货[｜|】]")&&text.Contains("该平台无现货",StringComparison.Ordinal);
            if(noSpot){rows.Add(Exchange(leg)+"   — / —  无现货");continue;}
            if(!valid||now-checkedAt>TimeSpan.FromMinutes(2)||!Regex.IsMatch(text,"【(?:官方|官方名单|Cexorer补充)[｜|]")){rows.Add(Exchange(leg)+"   ? / ?  未知");continue;}
            var body=text.Split("】：",2);var clauses=new List<string>();
            if(body.Length==2)foreach(var clause in Regex.Split(body[1],"[；;\\n]"))
            {
                var m=Regex.Match(clause,@"^\s*充(开|关|支持|延迟|拥堵|受限|未知|\?)/提(开|关|支持|延迟|拥堵|受限|未知|\?)\s+([^：:；;]+)\s*$");
                if(m.Success){string Status(string s)=>s switch{"开"=>"✓","关"=>"×","未知"=>"?",_=>s};clauses.Add(m.Groups[3].Value.Trim()+"   "+Status(m.Groups[1].Value)+" / "+Status(m.Groups[2].Value));}
            }
            rows.Add(Exchange(leg)+"   "+(clauses.Count>0?string.Join("；",clauses):"? / ?  未知"));
        }
        return rows.ToArray();
    }
}
