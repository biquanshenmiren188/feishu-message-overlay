using System.IO;
using System.Media;
using System.Windows.Media;
using System.Runtime.InteropServices;
namespace Overlay.App;
internal sealed class AlertAudio : IDisposable
{
    private readonly MediaPlayer player=new();
    // WinMM stops the process-wide waveform. Only its current owner may stop it.
    private static AlertAudio? waveOwner;
    [DllImport("winmm.dll",EntryPoint="PlaySoundW",CharSet=CharSet.Unicode)] private static extern bool PlaySound(string? path,nint module,uint flags);
    [DllImport("winmm.dll")] private static extern uint waveOutGetNumDevs();
    internal static bool PlayWave(string path)=>IsSupported(path) && PlaySound(System.IO.Path.GetFullPath(path),0,0x20000|1|2);
    internal static bool HasOutputDevice=>waveOutGetNumDevs()>0;
    internal static string BundledPath=>System.IO.Path.Combine(AppContext.BaseDirectory,"audio","notice.wav");
    private string pathName="";
    public string PathName {get=>pathName;set{
        var custom=LocalStorage.ResolveExistingFile(value);
        pathName=IsSupported(custom)?custom:IsSupported(BundledPath)?BundledPath:"";
    }}
    internal bool? LastWaveAccepted {get;private set;}
    public static bool IsSupported(string path)
    {
        try
        {
            var file=new FileInfo(path);if(file.Length is <12 or >2097152) return false;
            using var input=File.OpenRead(path);var header=new byte[12];if(input.Read(header)!=12)return false;
            return (System.Text.Encoding.ASCII.GetString(header,0,4)=="RIFF" && System.Text.Encoding.ASCII.GetString(header,8,4)=="WAVE") ||
                (System.IO.Path.GetExtension(path).Equals(".mp3",StringComparison.OrdinalIgnoreCase) &&
                 (System.Text.Encoding.ASCII.GetString(header,0,3)=="ID3" || (header[0]==255 && (header[1]&224)==224)));
        }
        catch { return false; }
    }
    public void Play(string selection="",int volume=100)
    {
        LastWaveAccepted=null;
        if(volume<=0)return;
        var chosen=SignalBands.FileOf(selection);
        var path=chosen is not null&&IsSupported(chosen)?chosen:PathName;
        if(path.Length==0||!IsSupported(path)){if(volume>=100)SystemSounds.Asterisk.Play();return;}
        try
        {
            Stop();
            if(volume>=100&&Path.GetExtension(path).Equals(".wav",StringComparison.OrdinalIgnoreCase))
            {
                LastWaveAccepted=PlayWave(path);
                waveOwner=LastWaveAccepted==true?this:null;
                if(LastWaveAccepted!=true)SystemSounds.Asterisk.Play();
                return;
            }
            player.Open(new Uri(Path.GetFullPath(path)));player.Volume=Math.Clamp(volume,0,100)/100d;player.Play();
        }
        catch {if(volume>=100)SystemSounds.Asterisk.Play();}
    }
    public void Stop()
    {
        if(ReferenceEquals(waveOwner,this)){PlaySound(null,0,0);waveOwner=null;}
        player.Close();
    }
    public void Dispose()=>Stop();
}
