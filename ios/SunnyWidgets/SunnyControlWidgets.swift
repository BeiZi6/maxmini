import AppIntents
import SwiftUI
import WidgetKit

/// Control Center & Lock Screen quick button: Voice call Sunny directly into dot-wave capsule.
struct SunnyVoiceControlWidget: ControlWidget {
    var body: some ControlWidgetConfiguration {
        StaticControlConfiguration(kind: "app.maxmini.control.voice") {
            ControlWidgetButton(action: QuickVoiceSunnyIntent()) {
                Label {
                    Text("语音呼叫 Sunny")
                } icon: {
                    Image("SunnyControlIcon")
                        .renderingMode(.template)
                }
            }
        }
        .displayName("向 Sunny 语音交办")
        .description("一键打开 Sunny 并启动点阵声浪语音输入。")
    }
}

/// Control Center & Lock Screen quick button: Jump straight into Remote Desktop.
struct SunnyRemoteDesktopControlWidget: ControlWidget {
    var body: some ControlWidgetConfiguration {
        StaticControlConfiguration(kind: "app.maxmini.control.desktop") {
            ControlWidgetButton(action: OpenRemoteDesktopIntent()) {
                Label("Sunny 远程桌面", systemImage: "macwindow")
            }
        }
        .displayName("Sunny 远程桌面")
        .description("一键直连已配对的电脑桌面。")
    }
}
