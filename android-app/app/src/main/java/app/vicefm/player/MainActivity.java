package app.vicefm.player;

import android.os.Bundle;
import androidx.annotation.OptIn;
import androidx.media3.common.util.UnstableApi;
import com.getcapacitor.BridgeActivity;

public final class MainActivity extends BridgeActivity {
    @OptIn(markerClass = UnstableApi.class)
    @Override public void onCreate(Bundle savedState) {
        registerPlugin(ViceNative.class);
        super.onCreate(savedState);
    }
}
