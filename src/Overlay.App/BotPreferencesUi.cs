using System.IO;
using System.Windows;
using System.Windows.Media;
using System.Windows.Controls;
using Overlay.Core;

namespace Overlay.App;

public partial class MainWindow
{
    private BotDeviceStore botDevices=null!;
    private BotDeviceChoice botChoice=BotDeviceChoice.Empty;
    private BotDisplayFilters localFilters=>botChoice.Filters;
    private ToneProfile unboundTones=ToneProfile.Default;
    private BotToneState? sharedTones;
    private Func<object,Task<System.Text.Json.JsonElement>>? toneTestTransport;
    private string activeBotCode="";

    private void InitializeBotPreferences(Preferences prefs)
    {
        unboundTones=prefs.RankTones?.Checked()??ToneProfile.Default;
        botDevices=new(App.SmokeMode?null:Path.Combine(LocalStorage.DirectoryPath,"bot-device.dpapi"));
        var code=pushBinding?.Code??"";
        // Seed only the first binding present at upgrade. Nothing from this
        // migration can initiate a server write.
        if(!botDevices.Has("")&&unboundTones!=ToneProfile.Default)
        {
            if(code!=""&&!botDevices.Has(code))botDevices.Save(code,new(BotDisplayFilters.None,unboundTones));
            botDevices.Save("",new(BotDisplayFilters.None,unboundTones));
        }
        SwitchBotProfile(code);
    }
    private void SwitchBotProfile(string code)
    {
        activeBotCode=code;
        sharedTones=null;
        botChoice=botDevices.Read(code);
        if(code.Length==0)botChoice=botChoice with{Draft=unboundTones};
        toneProfile=botChoice.Draft;
        opportunityBoard.SetFilters(localFilters);
        renderedRevision=-1;
        UpdateBotButtons();UpdateEmptyHint();
    }
    private void ReceiveBotTones(BotToneState incoming)
    {
        if(activeBotCode==""||pushBinding?.Code!=activeBotCode||incoming.Revision<=(sharedTones?.Revision??-1))return;
        sharedTones=incoming;
        toneProfile=BotToneState.Combine(incoming.Tones,botChoice.Draft);
        UpdateBotButtons();
    }
    private string SyncInfo()=>activeBotCode==""?"未绑定推送码 · 仅本机生效":
        sharedTones?.Tones!=null?"尾号 "+activeBotCode[^4..]+" · 同步分级铃声和音量":
        "仅本机生效 · 请先在网页「铃声设置」确认沿用";
    private void UpdateEmptyHint()=>EmptyHint.Text=localFilters.Active?"本区暂无符合筛选的消息":spotZone?"暂无 SS 现货消息":"暂无新消息";
    private bool paintingQuickRanks;

    // Work with the actual message pane width. Card columns may make the
    // overall window very wide while leaving only 300 DIPs for the controls.
    private void BotTopBarSizeChanged(object sender,SizeChangedEventArgs e)
    {
        if(!e.WidthChanged)return;
        var compact=e.NewSize.Width<333;
        ReadingTools.Margin=new Thickness(compact?2:5,0,0,0);
        DwellButton.Width=compact?30:34;
        HomeButton.Width=compact?20:24;
        QuickRanks.Margin=new Thickness(0,2,compact?4:8,2);
        StatePanel.Margin=new Thickness(0,0,compact?3:5,0);
        foreach(var icon in TopActions.Children.OfType<Control>())icon.Width=compact?24:28;

        // Leave room for the expiry warning even with a custom two-digit rank.
        RegularZone.Padding=SpotZone.Padding=new Thickness(compact?3:9,2,compact?3:9,2);
        BotFiltersButton.Padding=BotSoundButton.Padding=new Thickness(compact?2:5,1,compact?2:5,1);
    }

    private void SnapshotSpaceChanged(object sender,SizeChangedEventArgs e)=>PaintSnapshotLabel();
    private void PaintSnapshotLabel()
    {
        if(SnapshotLabel.Visibility!=Visibility.Visible||shownCloud is null)return;
        var stamp=shownCloud.CheckedAt.ToOffset(TimeSpan.FromHours(8)).ToString("HH:mm:ss");
        SnapshotLabel.ToolTip=$"已过期 · {stamp} UTC+8";
        SnapshotLabel.Text=SnapshotLabel.ActualWidth>=94?$"已过期 · {stamp}":"已过期";
    }

    private void ReflectQuickRanks()
    {
        paintingQuickRanks=true;
        try
        {
            QuickAny.IsChecked=localFilters.MinRank is null;
            QuickR1.IsChecked=localFilters.MinRank==1;
            QuickR2.IsChecked=localFilters.MinRank==2;
            QuickR3.IsChecked=localFilters.MinRank==3;
        }
        finally{paintingQuickRanks=false;}
    }

    private void QuickRankChecked(object sender,RoutedEventArgs e)
    {
        if(paintingQuickRanks)return;
        // Never drop symbols, strategies, venues or hidden-item rules when
        // returning to "不限". It clears only the minimum rank.
        long? minimum=sender==QuickAny?null:sender==QuickR1?1:sender==QuickR2?2:3;
        if(localFilters.MinRank==minimum)return;
        if(changingPushBinding){ReflectQuickRanks();return;}
        CommitBotFilters(localFilters with{MinRank=minimum});
    }

    private void CommitBotFilters(BotDisplayFilters filters)
    {
        if(ApplyBotFilters(filters))return;
        ReflectQuickRanks();
        MessageBox.Show(this,"本机设置无法保存，原筛选已保留。","筛选推送",MessageBoxButton.OK,MessageBoxImage.Warning);
    }

    private void UpdateBotButtons()
    {
        ReflectQuickRanks();
        var custom=localFilters.MinRank is not (null or 1 or 2 or 3);
        var extras=(localFilters with{MinRank=null}).Active;
        var selected=extras||custom;
        BotFiltersButton.Content=custom&&localFilters.MinRank<100?"筛选 R"+localFilters.MinRank+"+":selected?"已筛选":"筛选";
        BotFiltersButton.Foreground=selected?Brushes.RoyalBlue:Brushes.DarkSlateGray;
        BotFiltersButton.BorderBrush=selected?Brushes.CornflowerBlue:Brushes.LightSteelBlue;
        BotFiltersButton.ToolTip="筛选推送 · 仅本机生效"+(localFilters.Active?"\n"+string.Join(" · ",new[]{
            localFilters.MinRank is {} rank?"R"+rank+"+":"",localFilters.Symbol,
            string.Join("/",localFilters.Strategies),
            localFilters.BuyExchanges.Length>0?"买 "+string.Join("/",localFilters.BuyExchanges):"",
            localFilters.SellExchanges.Length>0?"卖 "+string.Join("/",localFilters.SellExchanges):""}.Where(s=>s.Length>0)):"");
        var audible=Sound.IsChecked==true&&toneProfile.Volume>0;
        BotSoundButton.Content=Sound.IsChecked!=true?"提醒关":audible?"提醒开":"音量0";
        BotSoundButton.Foreground=audible?Brushes.SeaGreen:Brushes.DarkSlateGray;
        BotSoundButton.BorderBrush=audible?Brushes.MediumSeaGreen:Brushes.LightSteelBlue;
        BotSoundButton.ToolTip=SyncInfo()+"\n提示音量 "+toneProfile.Volume+"% · 点击设置本机提醒";
    }
    private void BotFiltersClick(object sender,RoutedEventArgs e)
    {
        var code=activeBotCode;
        var dialog=new BotFilterWindow(localFilters){Owner=this,Topmost=Topmost};
        if(dialog.ShowDialog()!=true||activeBotCode!=code||localFilters.Same(dialog.Result))return;
        CommitBotFilters(dialog.Result);
    }
    private bool ApplyBotFilters(BotDisplayFilters filters)
    {
        var next=botChoice with{Filters=filters.Validate()};
        if(!botDevices.Save(activeBotCode,next))return false;
        botChoice=next;
        opportunityBoard.SetFilters(filters);
        UpdateBotButtons();UpdateEmptyHint();
        renderedRevision=-1;
        Render();
        return true;
    }
    private void ToneSettingsClick(object sender,RoutedEventArgs e)
    {
        var code=activeBotCode;
        var baseline=sharedTones;
        var initial=toneProfile;
        var dialog=new ToneSettingsWindow(initial,audio.PathName,Sound.IsChecked==true,SyncInfo())
        {
            Owner=settingsWindow is {IsVisible:true}?settingsWindow:this,Topmost=Topmost,
            Commit=(edited,enabled)=>SaveBotTonesAsync(code,baseline,initial,edited,enabled)
        };
        toneSettings=dialog;
        try{dialog.ShowDialog();}
        finally{toneSettings=null;}
    }
    private async Task<string?> SaveBotTonesAsync(string code,BotToneState? baseline,ToneProfile initial,ToneProfile edit,bool enabled)
    {
        const string different="推送码已切换，请重新打开铃声设置。";
        const string conflict="其他设备已更新铃声，已保留新版。请取消并重新打开后再修改。";
        if(changingPushBinding||code!=activeBotCode||code!=(pushBinding?.Code??""))return different;
        if(!BotToneState.Same(initial,edit))
        {
            if((baseline?.Revision??0)!=(sharedTones?.Revision??0))return conflict;
            if(!botDevices.Readable)return "无法读取本机设置，原文件已保留。";
            var draft=edit;
            if(baseline?.Tones is {} prior)
            {
                var portable=BotToneState.Portable(edit,prior);
                if(!BotToneState.Same(portable,prior))
                {
                    if(source is not CloudMessageSource cloud||!cloud.CanManage||cloud.StatusOf(shownCloud)!=CloudPhase.Live)
                        return "连接暂不可用，恢复后请再次保存。";
                    var request=new{op="bot-tones",request=new{revision=baseline.Revision,
                        tones=new{volume=portable.Volume,picks=portable.Picks}}};
                    var data=App.SmokeMode?await toneTestTransport!(request):await SendScopedCoinRulesAsync(code,request);
                    if(code!=activeBotCode)return different;
                    var result=BotToneState.Parse(data);
                    if(result?.Tones==null)return "尚未确认同步结果，请重新打开设置。";
                    ReceiveBotTones(result);
                    if(!BotToneState.Same(result.Tones,portable)||sharedTones?.Revision!=result.Revision)return conflict;
                }
                // The server is the source of portable settings. Cache only
                // per-device file overrides for this identity after adoption.
                draft=new(){Picks=edit.Picks.Where(x=>SignalBands.Local(x.Value)).ToDictionary()};
            }
            var next=botChoice with{Draft=draft};
            if(!botDevices.Save(code,next))return "本机保存失败，请检查设置目录后重试。";
            botChoice=next;
            if(code=="")unboundTones=draft;
            toneProfile=BotToneState.Combine(sharedTones?.Tones,draft);
        }
        Sound.IsChecked=enabled;
        UpdateBotButtons();SavePreferences();
        return null;
    }
}
