package app.vicefm.player;

import androidx.media3.common.C;
import androidx.media3.common.audio.AudioProcessor;
import androidx.media3.common.audio.BaseAudioProcessor;
import androidx.media3.common.util.UnstableApi;

import java.nio.ByteBuffer;

@UnstableApi
final class SpectrumProcessor extends BaseAudioProcessor {
    private static final int SIZE = 2048;
    private static final int BANDS = 11;
    private final double[] window = new double[SIZE];
    private final float[] input = new float[SIZE];
    private final double[] real = new double[SIZE];
    private final double[] imaginary = new double[SIZE];
    private final int[] reversed = new int[SIZE];
    private final double[] cos = new double[SIZE / 2];
    private final double[] sin = new double[SIZE / 2];
    private final double[] magnitudes = new double[SIZE / 2];
    private final float[] output = new float[BANDS];
    private final double[] edges = new double[BANDS + 1];
    volatile boolean enabled;
    private int collected, sinceSpectrum, sampleRate;

    SpectrumProcessor() {
        for (int i=0; i<SIZE; i++) {
            double phase = 2 * Math.PI * i / SIZE;
            window[i] = .42 - .5 * Math.cos(phase) + .08 * Math.cos(2 * phase);
            reversed[i] = Integer.reverse(i) >>> (32 - Integer.numberOfTrailingZeros(SIZE));
            if (i < cos.length) {
                cos[i] = Math.cos(phase);
                sin[i] = -Math.sin(phase);
            }
        }
    }

    @Override protected AudioFormat onConfigure(AudioFormat format) throws UnhandledAudioFormatException {
        if (format.encoding != C.ENCODING_PCM_16BIT) return AudioFormat.NOT_SET;
        return format;
    }

    @Override protected void onFlush() {
        collected = sinceSpectrum = 0;
        if (inputAudioFormat.sampleRate <= 0) return;
        sampleRate = inputAudioFormat.sampleRate;
        double high = Math.min(12500, sampleRate / 2.0);
        for (int i=0; i<edges.length; i++) edges[i] = 42 * Math.pow(high / 42, (double)i / BANDS) * SIZE / sampleRate;
        synchronized (output) { java.util.Arrays.fill(output, 0); }
    }

    @Override public void queueInput(ByteBuffer audio) {
        if (!audio.hasRemaining()) return;
        if (enabled) {
            int step = inputAudioFormat.channelCount * 2;
            for (int start = audio.position(); start + step <= audio.limit(); start += step) {
                int sample = 0;
                for (int offset = 0; offset < step; offset += 2) {
                    int low = audio.get(start + offset) & 255;
                    sample += (short)(low | audio.get(start + offset + 1) << 8);
                }
                input[collected & (SIZE-1)] = sample / (32768f * inputAudioFormat.channelCount);
                collected++;
                sinceSpectrum++;
                if (collected >= SIZE && sinceSpectrum >= sampleRate / 22) {
                    analyze();
                    sinceSpectrum = 0;
                    collected = SIZE + (collected & (SIZE - 1));
                }
            }
        } else {
            collected = sinceSpectrum = 0;
        }
        ByteBuffer passThrough = replaceOutputBuffer(audio.remaining());
        passThrough.put(audio).flip();
    }

    private void analyze() {
        for (int i=0; i<SIZE; i++) {
            real[reversed[i]] = input[(collected + i) & (SIZE - 1)] * window[i];
            imaginary[i] = 0;
        }
        for (int size=2; size<=SIZE; size*=2) {
            int half = size / 2;
            for (int base=0; base<SIZE; base+=size) {
                for (int j=0;j<half;j++) {
                    int a=base+j, b=a+half, twiddle=j*SIZE/size;
                    double r=real[b]*cos[twiddle]-imaginary[b]*sin[twiddle];
                    double im=real[b]*sin[twiddle]+imaginary[b]*cos[twiddle];
                    real[b]=real[a]-r;
                    imaginary[b]=imaginary[a]-im;
                    real[a]+=r;
                    imaginary[a]+=im;
                }
            }
        }
        for (int i=0;i<magnitudes.length;i++) {
            double value = Math.hypot(real[i], imaginary[i]) / (SIZE * .42);
            magnitudes[i] = value < .000089 ? 0 : Math.min(.032, value);
        }
        synchronized (output) {
            for (int band=0;band<BANDS;band++) {
                double low=edges[band], high=edges[band+1], sum=0, peak=0, width=0;
                for (int bin=(int)Math.floor(low+.5);bin<Math.min(magnitudes.length,Math.ceil(high-.5)+1);bin++) {
                    double weight = Math.max(0, Math.min(high,bin+.5)-Math.max(low,bin-.5));
                    double magnitude = magnitudes[bin];
                    sum += magnitude * magnitude * weight;
                    peak = Math.max(peak, magnitude);
                    width += weight;
                }
                output[band] = width == 0 ? 0 : (float)(.65*Math.sqrt(sum/width)+.35*peak);
            }
        }
    }

    float[] levels() {
        synchronized (output) { return output.clone(); }
    }
}
