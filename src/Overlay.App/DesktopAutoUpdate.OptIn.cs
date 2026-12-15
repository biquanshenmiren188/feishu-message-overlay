using System.Diagnostics;
using System.IO;
using System.Text.Json;
using System.Text.Json.Serialization;
using System.Windows.Threading;
using Overlay.Core;

namespace Overlay.App;

internal sealed record DesktopUpdateState(
    bool Enabled=false,DateTimeOffset NextCheck=default,string? FailedTag=null,
    string Status="仅手动更新，请点击检查更新",int OptInVersion=0,
    string? PendingTag=null,string? PendingHash=null)
{
    internal const int ConsentVersion=1;
    [JsonIgnore] internal bool OptedIn=>Enabled&&OptInVersion==ConsentVersion;
    internal DesktopUpdateState Manual()=>new(FailedTag:FailedTag);
}

internal sealed partial class DesktopAutoUpdate
{
    private static readonly TimeSpan CheckInterval=TimeSpan.FromHours(6);
    private readonly DispatcherTimer timer=new(DispatcherPriority.Background);
    private CancellationTokenSource? automaticCheck;
    private static string Ready(string tag)=>$"已准备 {tag}，下次启动时安装";
    private static string CachePath(string root)=>Path.Combine(root,"auto-package.zip");
    private static void RemoveCache(string root)
    {
        try{File.Delete(CachePath(root));}catch(IOException){}catch(UnauthorizedAccessException){}
    }

    private static DesktopUpdateState ReadState(string path)
    {
        try
        {
            if(File.Exists(path)&&new FileInfo(path).Length<=64*1024)
                return JsonSerializer.Deserialize<DesktopUpdateState>(File.ReadAllText(path))??new();
        }
        catch(Exception ex) when(ex is IOException or UnauthorizedAccessException or JsonException){}
        return new();
    }

    internal void Start()
    {
        timer.Tick-=OnCheckDue;
        timer.Tick+=OnCheckDue;
        Schedule();
    }

    private void Schedule()
    {
        timer.Stop();
        if(!Enabled||stop.IsCancellationRequested)return;
        // Leave startup/health checks alone, and do not poll repeatedly on quick restarts.
        var delay=state.NextCheck-DateTimeOffset.UtcNow;
        timer.Interval=delay<TimeSpan.FromSeconds(30)?TimeSpan.FromSeconds(30)
            :delay>CheckInterval?CheckInterval:delay;
        timer.Start();
    }

    private async void OnCheckDue(object? sender,EventArgs args)
    {
        timer.Stop();
        await CheckAutomaticallyAsync();
        Schedule();
    }

    internal async Task SetEnabledAsync(bool enabled)
    {
        if(!CanToggle||enabled==Enabled)return;
        var next=enabled
            ?state with{Enabled=true,OptInVersion=DesktopUpdateState.ConsentVersion,Status="自动升级已开启"}
            :state.Manual();
        try
        {
            LocalStorage.AtomicWrite(StatePath,JsonSerializer.SerializeToUtf8Bytes(next));
        }
        catch
        {
            state=state with{Status="无法保存升级设置，原设置未变"};
            Changed?.Invoke();return;
        }
        state=next;
        timer.Stop();
        if(!enabled)
        {
            automaticCheck?.Cancel();
            RemoveCache(directory);
        }
        Changed?.Invoke();
        if(enabled)
        {
            await CheckAutomaticallyAsync();
            Schedule();
        }
    }

    // This path only prepares a ZIP. The foreground program is never closed by a timer.
    internal async Task CheckAutomaticallyAsync()
    {
        if(!Enabled||busy||prepared is not null||stop.IsCancellationRequested)return;
        using var operation=CancellationTokenSource.CreateLinkedTokenSource(stop.Token);
        var ct=operation.Token;
        automaticCheck=operation;
        busy=true;
        var partial=Path.Combine(directory,Guid.NewGuid().ToString("N")+".part");
        try
        {
            state=state with{NextCheck=DateTimeOffset.UtcNow+CheckInterval,Status="正在检查正式版"};
            Save();
            var metadata=await transport.LatestAsync(ct,allowPrivate:false);
            ct.ThrowIfCancellationRequested();
            if(metadata.Private)throw new IOException("Automatic updates require the public release channel");
            var release=DesktopUpdates.SelectRelease(metadata.Json,CurrentVersion);
            available=release;
            privateRelease=false;
            if(release is null||release.Tag==state.FailedTag)
            {
                RemoveCache(directory);
                state=state with{PendingTag=null,PendingHash=null,
                    Status=release is null?"已是最新正式版（"+CurrentVersion+"）":"上次升级失败，已跳过此版本，可手动重试"};
            }
            else
            {
                if(!MatchesPending(state,release)||!File.Exists(CachePath(directory)))
                {
                    state=state with{PendingTag=null,PendingHash=null,Status="正在后台下载并校验 "+release.Tag};
                    Save();
                    await transport.DownloadAsync(release,false,partial,ct);
                    ct.ThrowIfCancellationRequested();
                    await Task.Run(()=>
                    {
                        if(new FileInfo(partial).Length!=release.Size)throw new InvalidDataException("Incomplete download");
                        DesktopUpdates.VerifyHash(partial,release.Sha256);
                    },ct);
                    ct.ThrowIfCancellationRequested();
                    File.Move(partial,CachePath(directory),true);
                }
                state=state with{PendingTag=release.Tag,PendingHash=release.Sha256,Status=Ready(release.Tag)};
            }
            Save();
        }
        catch(OperationCanceledException) when(ct.IsCancellationRequested){}
        catch
        {
            if(!ct.IsCancellationRequested)
            {
                state=state with{Status="自动检查或下载未完成，稍后重试，当前版本继续运行"};
                try{Save();}catch{}
            }
        }
        finally
        {
            try{File.Delete(partial);}catch(IOException){}catch(UnauthorizedAccessException){}
            automaticCheck=null;
            busy=false;
            if(!stop.IsCancellationRequested)Changed?.Invoke();
        }
    }

    private static bool MatchesPending(DesktopUpdateState saved,DesktopRelease release)=>
        saved.OptedIn&&saved.PendingTag==release.Tag&&saved.PendingHash==release.Sha256;

    internal static async Task WaitForInstallerAsync(string root,CancellationToken ct)
    {
        var path=Path.Combine(root,"install.lock");
        for(var attempt=0;File.Exists(path);attempt++)
        {
            ct.ThrowIfCancellationRequested();
            try
            {
                using var released=new FileStream(path,FileMode.Open,FileAccess.Read,FileShare.ReadWrite);
                return;
            }
            catch(IOException) when(attempt<260){await Task.Delay(250,ct);}
        }
    }

    internal static bool NormalLaunch(string[] args)=>args is [] or ["--startup-visible"] or ["--background"];

    internal static async Task<bool> TryInstallAtStartupAsync(string[] args)
    {
        if(App.SmokeMode||!NormalLaunch(args))return false;
        try
        {
            var root=Path.Combine(LocalStorage.DirectoryPath,"updates");
            using var transport=new GitHubUpdateTransport();
            var plan=await PrepareAtStartupAsync(root,transport,args.Contains("--background"));
            if(plan is null||!ReadState(plan.StatePath).OptedIn)return false;
            LaunchInstaller(plan);
            return true;
        }
        catch
        {
            // Offline, a revoked release, or any staging error must never prevent normal startup.
            return false;
        }
    }

    // Revalidate the live public release. A cached tag, hash or unpacked directory is never
    // an authority to install code. Only a fresh, fully verified extraction can be handed off.
    internal static async Task<DesktopUpdatePlan?> PrepareAtStartupAsync(
        string root,IDesktopUpdateTransport transport,bool background)
    {
        var path=Path.Combine(root,"state.json");
        var saved=ReadState(path);
        if(!saved.OptedIn||saved.PendingTag is null||saved.PendingHash is null)return null;
        var cached=CachePath(root);
        if(!File.Exists(cached)||saved.PendingTag==saved.FailedTag||
            DesktopUpdates.ParseVersion(saved.PendingTag)<=DesktopUpdates.ParseVersion(CurrentVersion))
        {
            ClearPending("待升级版本已失效");
            return null;
        }
        DesktopRelease? release;
        try
        {
            using var timeout=new CancellationTokenSource(TimeSpan.FromSeconds(4));
            var metadata=await transport.LatestAsync(timeout.Token,allowPrivate:false);
            if(metadata.Private)return null;
            release=DesktopUpdates.SelectRelease(metadata.Json,CurrentVersion);
        }
        catch(Exception ex) when(ex is IOException or OperationCanceledException or System.Net.Http.HttpRequestException)
        {
            // Keep the queue for the next ordinary launch, without an in-session install.
            return null;
        }
        if(release is null||!MatchesPending(saved,release))
        {
            ClearPending("正式版已变化，将重新检查");
            return null;
        }
        if(!MatchesPending(ReadState(path),release))return null;
        var session=Path.Combine(root,Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(session);
        var zip=Path.Combine(session,"package.zip");
        var package=Path.Combine(session,"package");
        try
        {
            File.Move(cached,zip);
            await Task.Run(()=>DesktopUpdates.ExtractVerified(zip,package,release.Tag,release.Sha256,release.Size));
        }
        catch
        {
            ClearPending("安装包校验未完成，继续使用当前版本");
            return null;
        }
        var current=ReadState(path);
        if(!MatchesPending(current,release))return null;
        // Consume the pending request before handoff. Recovery and health launches cannot loop.
        LocalStorage.AtomicWrite(path,JsonSerializer.SerializeToUtf8Bytes(current with
        {
            PendingTag=null,PendingHash=null,Status="正在升级到 "+release.Tag,
            NextCheck=DateTimeOffset.UtcNow+CheckInterval
        }));
        using var self=Process.GetCurrentProcess();
        return new(AppContext.BaseDirectory,package,release.Tag,zip,release.Sha256,release.Size,
            self.Id,self.StartTime.ToUniversalTime().Ticks,Path.Combine(session,"healthy.json"),background,path);

        void ClearPending(string message)
        {
            if(ReadState(path)!=saved)return;
            LocalStorage.AtomicWrite(path,JsonSerializer.SerializeToUtf8Bytes(saved with
            {
                PendingTag=null,PendingHash=null,Status=message,NextCheck=default
            }));
            RemoveCache(root);
        }
    }
}
