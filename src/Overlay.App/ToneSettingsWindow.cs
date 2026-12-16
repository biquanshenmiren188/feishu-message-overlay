using System.IO;
using System.Windows;
using System.Windows.Automation;
using System.Windows.Controls;
using System.Windows.Media;
using System.Windows.Threading;

namespace Overlay.App;

internal sealed class ToneSettingsWindow : Window
{
    private readonly AlertAudio preview=new();
    private readonly DispatcherTimer sequence=new(){Interval=TimeSpan.FromMilliseconds(1180)};
    private readonly StackPanel rows=new();
    private readonly Slider volume=new(){Minimum=0,Maximum=100,TickFrequency=1,IsSnapToTickEnabled=true,VerticalAlignment=VerticalAlignment.Center};
    private readonly TextBlock value=Text("",13);
    private readonly TextBlock status=Text("未单独设置的等级沿用当前提示音。同批只响一次。",12);
    private readonly Button listen=ActionButton("连播 15 款"), recommend=ActionButton("一键推荐");
    private readonly TextBox exact=new(){Width=84,Padding=new(7,5,7,5),MaxLength=34,Margin=new(0,0,8,0),VerticalContentAlignment=VerticalAlignment.Center};
    private Dictionary<string,string> choices;
    private Dictionary<string,string>? previous;
    private readonly CheckBox enabled=new(){Content="本机新消息提醒",VerticalContentAlignment=VerticalAlignment.Center,Margin=new Thickness(0,0,10,0)};
    internal Func<ToneProfile,bool,Task<string?>>? Commit{get;init;}
    private bool saving;
    private int index;
    private bool playing;
    internal ToneProfile Profile=>new(){Volume=(int)volume.Value,Picks=new(choices,StringComparer.Ordinal)};

    private static Brush Ink(string hex)=>new SolidColorBrush((Color)ColorConverter.ConvertFromString(hex));
    private static TextBlock Text(string content,double size)=>new(){Text=content,FontSize=size,VerticalAlignment=VerticalAlignment.Center,TextWrapping=TextWrapping.Wrap,Foreground=Ink("#314358")};
    private static Button ActionButton(string caption)=>new(){Content=caption,Margin=new(0,0,6,0),Padding=new(9,4,9,4),MinHeight=32,
        Background=Ink("#F4F8FD"),Foreground=Ink("#174C88"),BorderBrush=Ink("#C5D5E7"),BorderThickness=new(1)};
    private static void Add(DockPanel panel,UIElement element,Dock side){DockPanel.SetDock(element,side);panel.Children.Add(element);}
    internal ToneSettingsWindow(ToneProfile profile,string fallback,bool sound=false,string sync="未绑定推送码 · 设置仅保存在本机")
    {
        Title="铃声设置";Width=564;Height=634;MinWidth=482;MinHeight=376;
        MaxHeight=Math.Max(MinHeight,SystemParameters.WorkArea.Height-32);WindowStartupLocation=WindowStartupLocation.CenterOwner;
        Background=Brushes.White;FontFamily=new FontFamily("Microsoft YaHei UI");FontSize=13;
        ResizeMode=ResizeMode.CanResize;ShowInTaskbar=false;
        choices=new(profile.Picks,StringComparer.Ordinal);preview.PathName=fallback;
        var root=new DockPanel{Margin=new(18,14,14,14)};
        Content=new Border{Background=Brushes.White,Child=root};
        var head=new DockPanel{Margin=new(0,0,0,10)};
        var title=Text("分级提示音",19);title.FontWeight=FontWeights.SemiBold;
        Add(head,recommend,Dock.Right);Add(head,listen,Dock.Right);head.Children.Add(title);Add(root,head,Dock.Top);
        enabled.IsChecked=sound;
        var line=new DockPanel{Margin=new Thickness(0,0,6,7)};
        Add(line,enabled,Dock.Left);line.Children.Add(Text(sync,12));Add(root,line,Dock.Top);
        var soundRow=new DockPanel{Margin=new(0,4,6,4)};
        var vol=Text("提示音量",13);vol.Margin=new(0,0,12,0);value.Width=48;value.TextAlignment=TextAlignment.Right;
        Add(soundRow,vol,Dock.Left);Add(soundRow,value,Dock.Right);soundRow.Children.Add(volume);
        AutomationProperties.SetName(volume,"提示音量");volume.Value=profile.Volume;
        volume.ValueChanged+=(_,_)=>{value.Text=$"{volume.Value:0}%";StopPreview();};
        value.Text=$"{volume.Value:0}%";Add(root,soundRow,Dock.Top);
        var footer=new DockPanel{Margin=new(0,8,0,0)};
        var save=ActionButton("保存设置");save.Background=Ink("#125DB7");save.BorderBrush=save.Background;save.Foreground=Brushes.White;
        save.Click+=async (_,_)=>
        {
            if(saving)return;
            StopPreview();
            if(choices.Count>64){status.Text="最多保存 64 项，请移除部分单独设置。";return;}
            saving=true;root.IsEnabled=false;save.Content="保存中…";
            string? error=null;
            try{if(Commit!=null)error=await Commit(Profile,enabled.IsChecked==true);}
            catch(Exception){error="暂时无法保存，请检查网络后重试。";}
            finally{saving=false;root.IsEnabled=true;save.Content="保存设置";}
            if(error==null){DialogResult=true;return;}
            status.Foreground=Ink("#AE351B");status.Text=error;
        };
        var cancel=ActionButton("取消");cancel.IsCancel=true;
        var reset=ActionButton("全部沿用默认");reset.Click+=(_,_)=>{StopPreview();choices.Clear();Changed();BuildRows();};
        Add(footer,save,Dock.Right);Add(footer,cancel,Dock.Right);Add(footer,reset,Dock.Left);
        Add(root,footer,Dock.Bottom);
        var note=Text("提醒开关和导入的 WAV / MP3（≤ 2 MB）仅本机有效，原文件请保留。",12);
        note.Margin=new(0,7,0,1);Add(root,note,Dock.Bottom);
        var custom=new DockPanel{Margin=new(0,5,0,0),LastChildFill=false};
        var label=Text("单独设置等级",13);label.Margin=new(0,0,8,0);
        AutomationProperties.SetName(exact,"指定等级，例如 R12 或 R6+");exact.ToolTip="例如 R12、R6+";
        var insert=ActionButton("添加");insert.Click+=(_,_)=>AddExact();
        Add(custom,label,Dock.Left);Add(custom,exact,Dock.Left);Add(custom,insert,Dock.Left);
        Add(root,custom,Dock.Bottom);
        status.MinHeight=31;status.Foreground=Ink("#496782");Add(root,status,Dock.Top);
        var scroll=new ScrollViewer{VerticalScrollBarVisibility=ScrollBarVisibility.Auto,HorizontalScrollBarVisibility=ScrollBarVisibility.Disabled,Content=rows};
        root.Children.Add(scroll);BuildRows();
        listen.Click+=(_,_)=>{if(sequence.IsEnabled)StopPreview();else{index=0;Next();sequence.Start();}};
        recommend.Click+=(_,_)=>Recommend();
        sequence.Tick+=(_,_)=>Next();
        Closing+=(_,e)=>{e.Cancel=saving;StopPreview();};
        Closed+=(_,_)=>preview.Dispose();
    }
    private void Changed()
    {
        status.Foreground=Ink("#496782");previous=null;recommend.Content="一键推荐";status.Text="点击「保存设置」后生效，取消会保留原设置。";
    }
    internal void Recommend()
    {
        StopPreview();
        if(previous is not null){choices=previous;Changed();status.Text="已撤销本次推荐。";}
        else
        {
            previous=new(choices);
            for(var i=0;i<SignalBands.Keys.Length;i++)choices[SignalBands.Keys[i]]=SignalBands.Suggested[i];
            recommend.Content="撤销推荐";status.Text="已分配七档声音。单独设置的具体等级优先生效。";
        }
        BuildRows();
    }
    private void AddExact()
    {
        var key=SignalBands.Exact(exact.Text);
        if(key is null){status.Text="请输入有效等级，例如 R12 或 R6+。";return;}
        if(choices.ContainsKey(key)||SignalBands.Keys.Contains(key)){status.Text="这个等级已在列表中。";return;}
        if(choices.Count>=55){status.Text="单独设置的等级已达上限。";return;}
        choices[key]="";exact.Clear();Changed();BuildRows();(rows.Children[rows.Children.Count-1] as FrameworkElement)?.BringIntoView();
    }
    private void BuildRows()
    {
        rows.Children.Clear();
        for(var i=0;i<SignalBands.Keys.Length;i++)AddRow(SignalBands.Keys[i],SignalBands.Captions[i],i,false);
        foreach(var key in choices.Keys.Except(SignalBands.Keys).OrderBy(s=>s.Length).ThenBy(s=>s,StringComparer.Ordinal))
        {
            var n=key.TrimStart('R').TrimEnd('+');
            AddRow(key,key,n.Length>1?6:SignalBands.Band(n[0]-'0'),true);
        }
    }
    private void AddRow(string key,string caption,int band,bool extra)
    {
        var row=new DockPanel{Margin=new(0,4,0,4)};
        var colors=SignalBands.Palette[band];
        var text=Text(caption,13);text.Foreground=Ink(colors.Ink);text.FontWeight=FontWeights.SemiBold;
        text.TextAlignment=TextAlignment.Center;text.TextWrapping=TextWrapping.NoWrap;text.TextTrimming=TextTrimming.CharacterEllipsis;
        var label=new Border{Child=text,BorderBrush=Ink(colors.Edge),BorderThickness=new(1.7),CornerRadius=new(5),Width=65,Margin=new(0,0,9,0),ToolTip=caption,Padding=new(2,1,2,1)};
        Add(row,label,Dock.Left);
        var chosen=choices.GetValueOrDefault(key)??"";
        var select=new ComboBox{MinHeight=34,Padding=new(5,3,5,3),Margin=new(0,0,8,0),VerticalContentAlignment=VerticalAlignment.Center};
        AutomationProperties.SetName(select,caption+" 提示音");
        void Option(string id,string title){var item=new ComboBoxItem{Content=title,Tag=id,ToolTip=title};select.Items.Add(item);if(chosen==id)select.SelectedItem=item;}
        if(extra)Option("","沿用分档设置");
        Option("default","默认提示音");
        if(!extra&&chosen=="")select.SelectedIndex=0;
        foreach(var cue in SignalBands.Cues)Option(cue.Id,cue.Title);
        if(select.SelectedIndex<0)Option(chosen,Path.GetFileName(chosen)+(File.Exists(chosen)?"":"（文件缺失）"));
        select.SelectionChanged+=(_,_)=>{if(select.SelectedItem is ComboBoxItem{Tag:string id}){StopPreview();choices[key]=id;Changed();}};
        if(extra)
        {
            var remove=ActionButton("移除");remove.Click+=(_,_)=>{StopPreview();choices.Remove(key);Changed();BuildRows();};
            Add(row,remove,Dock.Right);
        }
        var pick=ActionButton("导入");pick.Click+=(_,_)=>
        {
            var picker=new Microsoft.Win32.OpenFileDialog{Filter="提示音 (*.wav;*.mp3)|*.wav;*.mp3",Title="选择本地提示音"};
            if(picker.ShowDialog(this)!=true)return;
            if(!SignalBands.Known(picker.FileName)||!AlertAudio.IsSupported(picker.FileName)){status.Text="请选择有效的本机 WAV 或 MP3 文件，最大 2 MB。";return;}
            StopPreview();choices[key]=picker.FileName;Changed();BuildRows();
        };
        var play=ActionButton("试听");play.Click+=(_,_)=>{
            StopPreview();var id=choices.GetValueOrDefault(key)??"";
            if(extra&&id.Length==0&&key.EndsWith('+'))id=choices.GetValueOrDefault(key.TrimEnd('+'))??"";
            if(extra&&id.Length==0)id=choices.GetValueOrDefault(SignalBands.Keys[band])??"";
            Preview(id,caption);
        };
        AutomationProperties.SetName(play,caption+" 试听");AutomationProperties.SetName(pick,caption+" 导入");
        Add(row,pick,Dock.Right);Add(row,play,Dock.Right);row.Children.Add(select);rows.Children.Add(row);
    }
    private void Preview(string id,string title)
    {
        if(volume.Value==0){status.Text="当前音量为 0，请调高后试听。";return;}
        playing=true;status.Text="正在试听 · "+title;
        if(!App.SmokeMode)preview.Play(id,(int)volume.Value);
    }
    private void Next()
    {
        if(index==SignalBands.Cues.Length){StopPreview();return;}
        var cue=SignalBands.Cues[index++];listen.Content="停止连播";
        Preview(cue.Id,$"{index} / {SignalBands.Cues.Length} · {cue.Title}");
    }
    internal void StopPreview()
    {
        sequence.Stop();listen.Content="连播 15 款";
        if(!playing)return;
        playing=false;preview.Stop();status.Text="试听已停止。";
    }
}
