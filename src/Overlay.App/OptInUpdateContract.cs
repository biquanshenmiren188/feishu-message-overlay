using System.IO;
using System.IO.Compression;
using System.Security.Cryptography;
using System.Text.Json;
using Overlay.Core;

namespace Overlay.App;

public partial class MainWindow
{
    // In-memory release channel. No executable code, real user state, GitHub or notifications.
    private sealed class AutoUpdateFixture : IDesktopUpdateTransport
    {
        internal const string Tag="v2099.04.01.1";
        internal int Checks,Downloads;
        internal bool UsedPrivate,Offline,PreRelease,Corrupt;
        internal readonly TaskCompletionSource DownloadStarted=new(TaskCreationOptions.RunContinuationsAsynchronously);
        internal TaskCompletionSource? HoldDownload;
        internal readonly byte[] Zip;
        internal AutoUpdateFixture()
        {
            using var stream=new MemoryStream();
            using(var zip=new ZipArchive(stream,ZipArchiveMode.Create,true))
            {
                const string exe="FeishuMessageOverlay.exe";
                byte[] bytes="synthetic payload only"u8.ToArray();
                using(var file=zip.CreateEntry(exe).Open())file.Write(bytes);
                using var manifest=zip.CreateEntry("update-manifest.json").Open();
                JsonSerializer.Serialize(manifest,new UpdateManifest(1,Tag,new(){[exe]=Convert.ToHexString(SHA256.HashData(bytes))}));
            }
            Zip=stream.ToArray();
        }
        public Task<(string Json,bool Private)> LatestAsync(CancellationToken ct,bool allowPrivate=true)
        {
            Checks++;UsedPrivate|=allowPrivate;
            if(Offline)throw new IOException("Simulated offline");
            var name=$"FeishuMessageOverlay-{Tag}-win-x64.zip";
            return Task.FromResult((JsonSerializer.Serialize(new
            {
                draft=false,prerelease=PreRelease,tag_name=Tag,
                assets=new[]{new{name,state="uploaded",size=Zip.Length,digest="sha256:"+Convert.ToHexString(SHA256.HashData(Zip)),
                    browser_download_url=$"https://github.com/{DesktopUpdates.Repository}/releases/download/{Tag}/{name}"}}
            }),false));
        }
        public async Task DownloadAsync(DesktopRelease release,bool isPrivate,string zip,CancellationToken ct)
        {
            Downloads++;UsedPrivate|=isPrivate;
            await File.WriteAllBytesAsync(zip,Corrupt?new byte[Zip.Length]:Zip,ct);
            DownloadStarted.TrySetResult();
            if(HoldDownload is not null)await HoldDownload.Task.WaitAsync(ct);
        }
        public void Dispose(){}
    }

    private async Task RunOptInUpdateContractAsync(string output)
    {
        var root=Path.Combine(output,"opt-in-"+Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(root);
        var path=Path.Combine(root,"state.json");
        var cache=Path.Combine(root,"auto-package.zip");
        DesktopUpdateState Read()=>JsonSerializer.Deserialize<DesktopUpdateState>(File.ReadAllText(path))!;
        void Write(DesktopUpdateState value)=>File.WriteAllText(path,JsonSerializer.Serialize(value));
        var checks=new List<string>();
        void Check(bool ok,string name){if(!ok)throw new InvalidOperationException(name);checks.Add(name);}
        Check(DesktopAutoUpdate.NormalLaunch([])&&DesktopAutoUpdate.NormalLaunch(["--startup-visible"])&&
            DesktopAutoUpdate.NormalLaunch(["--background"])&&!DesktopAutoUpdate.NormalLaunch(["--recovered-by","1","2"])&&
            !DesktopAutoUpdate.NormalLaunch(["--update-health-receipt","file"])&&!DesktopAutoUpdate.NormalLaunch(["--setup"]),
            "only ordinary launches may consume a queued update");
        Task idle;
        using(var transaction=new FileStream(Path.Combine(root,"install.lock"),FileMode.CreateNew,FileAccess.ReadWrite,FileShare.None))
        {
            idle=DesktopAutoUpdate.WaitForInstallerAsync(root,CancellationToken.None);
            Check(!idle.IsCompleted,"the old updater cannot overwrite an early tray choice while it owns the lock");
        }
        await idle.WaitAsync(TimeSpan.FromSeconds(5));
        var channel=new AutoUpdateFixture();
        using(var updater=new DesktopAutoUpdate(this,channel,root))
        {
            updater.Start();
            await updater.CheckAutomaticallyAsync();
            Check(!updater.Enabled&&channel.Checks==0&&!File.Exists(path),"a fresh installation starts manual and offline");
            using var menu=new System.Windows.Forms.ContextMenuStrip();
            AddUpdateMenu(menu);
            desktopUpdates=updater;
            updater.Changed+=RefreshUpdateMenu;
            try
            {
                RefreshUpdateMenu();
                Check(updateAutoItem is {Checked:false,Enabled:true}&&updateCheckItem!.Enabled&&!updateInstallItem!.Enabled,
                    "tray starts unchecked with manual check available");
                updateAutoItem!.PerformClick();
                await channel.DownloadStarted.Task.WaitAsync(TimeSpan.FromSeconds(5));
                for(var i=0;i<100&&updater.Busy;i++)await Task.Delay(25);
                Check(updater.Enabled&&Read().OptedIn&&updateAutoItem.Checked&&Read().PendingTag==AutoUpdateFixture.Tag&&
                    File.Exists(cache)&&!exiting&&!Directory.EnumerateDirectories(root).Any(),"tray opt-in saves and stages without executing");
                await updater.CheckAutomaticallyAsync();
                Check(channel.Checks==2&&channel.Downloads==1&&!channel.UsedPrivate&&Read().NextCheck>DateTimeOffset.UtcNow.AddHours(5),
                    "repeated background checks reuse the staged ZIP and never invoke private CLI");
                updateAutoItem.PerformClick();
                await Dispatcher.InvokeAsync(()=>{},System.Windows.Threading.DispatcherPriority.ApplicationIdle);
                Check(!updater.Enabled&&!Read().OptedIn&&Read().PendingTag is null&&!File.Exists(cache)&&!updateAutoItem.Checked,
                    "tray opt-out clears the pending update");
            }
            finally
            {
                updater.Changed-=RefreshUpdateMenu;
                desktopUpdates=null;
            }
        }
        var blocked=new AutoUpdateFixture{HoldDownload=new()};
        using(var updater=new DesktopAutoUpdate(this,blocked,root))
        {
            var running=updater.SetEnabledAsync(true);
            await blocked.DownloadStarted.Task.WaitAsync(TimeSpan.FromSeconds(5));
            await updater.CheckAsync();
            await updater.CheckAutomaticallyAsync();
            Check(blocked.Checks==1&&updater.CanToggle,"automatic and manual work cannot overlap");
            await updater.SetEnabledAsync(false);
            await running;
            Check(!Read().OptedIn&&!File.Exists(cache)&&!Directory.EnumerateFiles(root,"*.part").Any()&&!updater.Busy,
                "disabling in flight cancels and discards the partial download");
        }
        var network=new AutoUpdateFixture{Corrupt=true};
        using(var updater=new DesktopAutoUpdate(this,network,root))
        {
            await updater.SetEnabledAsync(true);
            Check(Read().PendingTag is null&&!File.Exists(cache)&&!exiting,"bad download cannot arm an install");
            network.Corrupt=false;
            await updater.CheckAutomaticallyAsync();
        }
        var pending=Read();
        Check(pending.OptedIn&&pending.PendingTag==AutoUpdateFixture.Tag&&File.Exists(cache),"a good download is ready for another launch");
        using(var restarted=new DesktopAutoUpdate(this,network,root))
            Check(restarted.Enabled&&restarted.Status.Contains(AutoUpdateFixture.Tag),"explicit opt-in survives restart");
        var startup=network;
        Task<DesktopUpdatePlan?> Prepare()=>DesktopAutoUpdate.PrepareAtStartupAsync(root,startup,true);
        void RestorePending(){Write(pending);File.WriteAllBytes(cache,network.Zip);}
        var before=startup.Checks;
        foreach(var json in new[]{"{bad",JsonSerializer.Serialize(pending with{OptInVersion=0}),
            JsonSerializer.Serialize(pending with{Enabled=false}),JsonSerializer.Serialize(pending with{OptInVersion=2})})
        {
            File.WriteAllText(path,json);
            Check(await Prepare() is null&&startup.Checks==before,"missing or invalid consent blocks startup network and install");
        }
        Write(pending with{PendingTag=DesktopAutoUpdate.CurrentVersion});
        Check(await Prepare() is null&&startup.Checks==before,"an equal version is never reinstalled");
        RestorePending();
        startup.Offline=true;
        Check(await Prepare() is null&&Read()==pending&&File.Exists(cache),"offline leaves a valid queue for a future normal launch");
        startup.Offline=false;
        startup.PreRelease=true;
        Check(await Prepare() is null&&!File.Exists(cache)&&Read().PendingTag is null,"withdrawn or prerelease update is discarded");
        startup.PreRelease=false;
        RestorePending();
        Write(pending with{PendingHash=new string('a',64)});
        Check(await Prepare() is null&&!File.Exists(cache),"changed digest invalidates the queued release");
        RestorePending();
        File.WriteAllBytes(cache,new byte[network.Zip.Length]);
        Check(await Prepare() is null&&Read().PendingTag is null&&!exiting,"same-size cache tampering is detected");
        RestorePending();
        var oldDownloads=startup.Downloads;
        var plan=await Prepare();
        Check(plan is {Background:true,Tag:AutoUpdateFixture.Tag}&&File.Exists(plan.Zip)&&!File.Exists(cache)&&
            DesktopUpdates.VerifyDirectory(plan.Package,plan.Tag).Version==plan.Tag&&Read().PendingTag is null&&Read().OptedIn&&
            startup.Downloads==oldDownloads&&!startup.UsedPrivate,"only a revalidated extraction is handed to the installer");
        Check(await Prepare() is null,"a queued update can only be consumed once");
        Write(pending with{FailedTag=AutoUpdateFixture.Tag,PendingTag=null,PendingHash=null});
        using(var rollback=new DesktopAutoUpdate(this,startup,root))
        {
            await rollback.CheckAutomaticallyAsync();
            Check(startup.Downloads==oldDownloads&&!File.Exists(cache)&&rollback.CanInstall,
                "rolled-back version is skipped automatically and remains available for manual retry");
        }
        File.WriteAllText(Path.Combine(output,"opt-in-update-contract.json"),JsonSerializer.Serialize(new{passed=true,checks,realNetwork=false}));
    }
}
