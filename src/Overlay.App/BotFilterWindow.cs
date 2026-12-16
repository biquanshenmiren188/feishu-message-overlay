using System.Globalization;
using System.Windows;
using System.Windows.Automation;
using System.Windows.Controls;
using System.Windows.Media;
using Overlay.Core;

namespace Overlay.App;

internal sealed class BotFilterWindow : Window
{
    private readonly TextBox symbol=Field("币种",200);
    private readonly TextBox rank=Field("自定义最低等级",16);
    private readonly List<CheckBox> modes=[],buy=[],sell=[];
    private readonly TextBlock status=Text("",12,"#466079");
    private readonly Dictionary<Button,string> presets=[];
    internal BotDisplayFilters Result{get;private set;}
    private static Brush ColorOf(string hex)=>new SolidColorBrush((Color)ColorConverter.ConvertFromString(hex));
    private static TextBlock Text(string value,double size=13,string color="#283E55")=>new(){Text=value,FontSize=size,
        Foreground=ColorOf(color),TextWrapping=TextWrapping.Wrap,VerticalAlignment=VerticalAlignment.Center};
    private static TextBox Field(string name,int length)
    {
        var field=new TextBox{MaxLength=length,FontSize=14,VerticalContentAlignment=VerticalAlignment.Center,
            MinHeight=32,Padding=new Thickness(7,3,7,3),BorderBrush=ColorOf("#C6D5E4")};
        AutomationProperties.SetName(field,name);
        return field;
    }
    private static Button ButtonOf(string name)=>new(){Content=name,Background=ColorOf("#F3F7FB"),Foreground=ColorOf("#174C88"),
        Padding=new Thickness(12,4,12,4),MinHeight=32,BorderBrush=ColorOf("#C5D5E7"),Margin=new Thickness(0,0,6,0)};
    private static void Add(DockPanel panel,UIElement item,Dock side)
    {DockPanel.SetDock(item,side);panel.Children.Add(item);}

    internal BotFilterWindow(BotDisplayFilters initial)
    {
        Result=initial;
        Title="筛选推送";Width=488;Height=552;MinWidth=375;MinHeight=300;
        MaxHeight=Math.Max(MinHeight,SystemParameters.WorkArea.Height-32);
        Background=Brushes.White;FontFamily=new FontFamily("Microsoft YaHei UI");FontSize=13;
        WindowStartupLocation=WindowStartupLocation.CenterOwner;ShowInTaskbar=false;
        var root=new DockPanel{Margin=new Thickness(18,15,12,14)};
        Content=new Border{Child=root,Background=Brushes.White};
        var title=Text("筛选推送",19);title.FontWeight=FontWeights.SemiBold;Add(root,title,Dock.Top);
        var note=Text("仅本机生效。消息、卡片、列表和新消息提醒一起筛选。",12,"#526D88");
        note.Margin=new Thickness(0,5,0,2);Add(root,note,Dock.Top);
        var footer=new DockPanel{Margin=new Thickness(0,8,0,0),LastChildFill=false};
        var apply=ButtonOf("应用筛选");apply.IsDefault=true;apply.Background=ColorOf("#125DB7");apply.Foreground=Brushes.White;
        apply.BorderBrush=apply.Background;apply.Click+=(_,_)=>Apply();
        var cancel=ButtonOf("取消");cancel.IsCancel=true;
        var clear=ButtonOf("重置筛选");clear.Click+=(_,_)=>ShowValues(BotDisplayFilters.None);
        Add(footer,apply,Dock.Right);Add(footer,cancel,Dock.Right);Add(footer,clear,Dock.Left);
        Add(root,footer,Dock.Bottom);Add(root,status,Dock.Bottom);
        var fields=new StackPanel{Margin=new Thickness(0,0,6,6)};
        void Heading(string caption)
        {
            var label=Text(caption);label.FontWeight=FontWeights.SemiBold;
            label.Margin=new Thickness(0,12,0,6);fields.Children.Add(label);
        }
        Heading("最低等级");
        var ranks=new WrapPanel();
        foreach(var number in new[]{"","1","2","3"})
        {
            var select=ButtonOf(number==""?"不限":"R"+number+"+");presets[select]=number;
            select.Click+=(_,_)=>{rank.Text=number;rank.CaretIndex=number.Length;};
            ranks.Children.Add(select);
        }
        ranks.Children.Add(Text(" 自定义  R"));rank.Width=67;rank.ToolTip="可输入任意非负整数，留空不限";ranks.Children.Add(rank);
        ranks.Children.Add(Text(" +"));fields.Children.Add(ranks);
        rank.TextChanged+=(_,_)=>{
            foreach(var (button,n) in presets)
            {
                var selected=rank.Text.Trim()==n;
                button.Background=ColorOf(selected?"#DCEEFF":"#F3F7FB");
                button.BorderBrush=ColorOf(selected?"#3081CE":"#C5D5E7");
                button.FontWeight=selected?FontWeights.SemiBold:FontWeights.Normal;
            }
        };
        Heading("币种  ·  多个币种用空格或逗号隔开");
        fields.Children.Add(symbol);
        void Options(string label,string[] items,List<CheckBox> group)
        {
            Heading(label);
            var panel=new WrapPanel();
            foreach(var item in items)
            {
                var box=new CheckBox{Content=item,Foreground=ColorOf("#263D57"),MinWidth=103,MinHeight=27,VerticalContentAlignment=VerticalAlignment.Center};
                AutomationProperties.SetName(box,label+" "+item);group.Add(box);panel.Children.Add(box);
            }
            fields.Children.Add(panel);
        }
        Options("策略",BotDisplayFilters.Modes,modes);
        Options("买入交易所",BotDisplayFilters.Venues,buy);
        Options("卖出交易所",BotDisplayFilters.Venues,sell);
        root.Children.Add(new ScrollViewer{Content=fields,VerticalScrollBarVisibility=ScrollBarVisibility.Auto,HorizontalScrollBarVisibility=ScrollBarVisibility.Disabled});
        ShowValues(initial);
    }
    internal void ShowValues(BotDisplayFilters value)
    {
        symbol.Text=value.Symbol;rank.Text=value.MinRank?.ToString(CultureInfo.InvariantCulture)??"";
        rank.RaiseEvent(new TextChangedEventArgs(TextBox.TextChangedEvent,UndoAction.None));
        static void Select(List<CheckBox> fields,string[] selected)
        {foreach(var item in fields)item.IsChecked=selected.Contains((string)item.Content);}
        Select(modes,value.Strategies);Select(buy,value.BuyExchanges);Select(sell,value.SellExchanges);
        status.Foreground=ColorOf("#526D88");status.Text="每项可多选，留空表示不限。点击「应用筛选」后生效。";
    }
    internal BotDisplayFilters ReadValues()
    {
        var raw=rank.Text.Trim().Normalize(System.Text.NormalizationForm.FormKC);
        long? min=null;
        if(raw.Length!=0)
        {
            if(!long.TryParse(raw,NumberStyles.None,CultureInfo.InvariantCulture,out var n)||n>9007199254740991)
                throw new ArgumentException("最低等级请填非负整数，留空表示不限。");
            min=n;
        }
        static string[] Selected(List<CheckBox> fields)=>fields.Where(v=>v.IsChecked==true).Select(v=>(string)v.Content).ToArray();
        return new BotDisplayFilters{Symbol=symbol.Text.Trim(),MinRank=min,Strategies=Selected(modes),
            BuyExchanges=Selected(buy),SellExchanges=Selected(sell)}.Validate();
    }
    private void Apply()
    {
        try{Result=ReadValues();DialogResult=true;}
        catch(ArgumentException ex){status.Foreground=ColorOf("#B42318");status.Text=ex.Message;rank.Focus();}
    }
}
