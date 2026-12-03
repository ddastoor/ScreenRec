#define _DEFAULT_SOURCE
#define _POSIX_C_SOURCE 200809L

#include "../src/core.h"

#include <assert.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <unistd.h>

static bool argv_contains_pair(char **argv, const char *flag, const char *val) {
    for (int i = 0; argv[i] != NULL && argv[i + 1] != NULL; i++) {
        if (strcmp(argv[i], flag) == 0 && strcmp(argv[i + 1], val) == 0) {
            return true;
        }
    }
    return false;
}

static bool argv_contains(char **argv, const char *token) {
    for (int i = 0; argv[i] != NULL; i++) {
        if (strcmp(argv[i], token) == 0) return true;
    }
    return false;
}

static const char *argv_get_flag_value(char **argv, const char *flag) {
    for (int i = 0; argv[i] != NULL && argv[i + 1] != NULL; i++) {
        if (strcmp(argv[i], flag) == 0) {
            return argv[i + 1];
        }
    }
    return NULL;
}

static int count_occurrences(char **argv, const char *flag, const char *val) {
    int count = 0;
    for (int i = 0; argv[i] != NULL && argv[i + 1] != NULL; i++) {
        if (strcmp(argv[i], flag) == 0 && strcmp(argv[i + 1], val) == 0) {
            count++;
        }
    }
    return count;
}

static void write_exec_script(const char *path, const char *body) {
    FILE *fp = fopen(path, "w");
    assert(fp != NULL);
    fputs(body, fp);
    fclose(fp);
    assert(chmod(path, 0755) == 0);
}

static void test_display_detection(void) {
    SrDisplayInfo info;

    /* 1. Wayland + XWayland prioritizes Wayland over DISPLAY=:0 */
    sr_detect_display_from_inputs(
        "wayland",
        "wayland-0",
        ":0",
        "KDE",
        "/run/user/1000/wayland-0",
        "/tmp/.X11-unix/X0",
        "",
        &info
    );
    assert(info.protocol == SR_PROTO_WAYLAND);
    assert(info.has_xwayland == true);
    assert(strcmp(info.label, "Wayland (with XWayland)") == 0);

    /* 2. GUI-launched with NO CLI env vars: detects Wayland purely from /run/user/1000/wayland-0 */
    sr_detect_display_from_inputs(
        "",
        "",
        "",
        "",
        "/run/user/1000/wayland-0",
        "/tmp/.X11-unix/X0",
        "",
        &info
    );
    assert(info.protocol == SR_PROTO_WAYLAND);
    assert(info.has_xwayland == true);
    assert(strstr(info.detected_via, "Wayland socket") != NULL);
    assert(strcmp(info.wayland_display, "wayland-0") == 0);
    assert(strcmp(info.x11_display, ":0") == 0);

    /* 3. Explicit XDG_SESSION_TYPE=x11 with WAYLAND_DISPLAY="" must NOT be overridden by host wayland socket */
    sr_detect_display_from_inputs(
        "x11",
        "",
        ":96",
        "XFCE",
        "/run/user/1000/wayland-0",
        "/tmp/.X11-unix/X96",
        "wayland",
        &info
    );
    assert(info.protocol == SR_PROTO_X11);
    assert(info.has_xwayland == false);
    assert(strcmp(info.x11_display, ":96") == 0);
    assert(strcmp(info.detected_via, "XDG_SESSION_TYPE=x11") == 0);

    /* 4. GUI-launched with NO CLI env vars on X11: detects X11 from /tmp/.X11-unix/X0 */
    sr_detect_display_from_inputs(
        "",
        "",
        "",
        "XFCE",
        "",
        "/tmp/.X11-unix/X0",
        "",
        &info
    );
    assert(info.protocol == SR_PROTO_X11);
    assert(info.has_xwayland == false);
    assert(strcmp(info.x11_display, ":0") == 0);
    assert(strstr(info.detected_via, "X11 socket") != NULL);

    /* 5. Pure Wayland without XWayland */
    sr_detect_display_from_inputs(
        "wayland",
        "wayland-1",
        "",
        "GNOME",
        "",
        "",
        "",
        &info
    );
    assert(info.protocol == SR_PROTO_WAYLAND);
    assert(info.has_xwayland == false);
    assert(strcmp(info.label, "Wayland") == 0);
    assert(strcmp(info.wayland_display, "wayland-1") == 0);

    /* 6. Logind fallback for Wayland and X11 */
    sr_detect_display_from_inputs("", "", "", "", "", "", "wayland", &info);
    assert(info.protocol == SR_PROTO_WAYLAND);
    sr_detect_display_from_inputs("", "", "", "", "", "", "x11", &info);
    assert(info.protocol == SR_PROTO_X11);

    /* 7. Headless when neither Wayland nor X11 exists, plus NULL-safe handling */
    sr_detect_display_from_inputs(NULL, NULL, NULL, NULL, NULL, NULL, NULL, &info);
    assert(info.protocol == SR_PROTO_HEADLESS);
    sr_detect_display_from_inputs("", "", "", "", "", "", "", NULL);
}

static void test_region_normalization_and_parsing(void) {
    /* 1. Standard top-left -> bottom-right drag */
    SrRegionRect r = sr_normalize_region_rect(100, 80, 420, 320, 1920, 1080);
    assert(r.valid == true);
    assert(r.x == 100);
    assert(r.y == 80);
    assert(r.width == 320);
    assert(r.height == 240);

    /* 2. Reversed drag from bottom-right -> top-left */
    r = sr_normalize_region_rect(420, 320, 100, 80, 1920, 1080);
    assert(r.valid == true);
    assert(r.x == 100);
    assert(r.y == 80);
    assert(r.width == 320);
    assert(r.height == 240);

    /* 3. Crossed drags (top-right -> bottom-left and bottom-left -> top-right) */
    r = sr_normalize_region_rect(420, 80, 100, 320, 1920, 1080);
    assert(r.valid == true);
    assert(r.x == 100 && r.y == 80 && r.width == 320 && r.height == 240);

    r = sr_normalize_region_rect(100, 320, 420, 80, 1920, 1080);
    assert(r.valid == true);
    assert(r.x == 100 && r.y == 80 && r.width == 320 && r.height == 240);

    /* 4. Odd coordinates and odd dimensions clamped to even H.264 width/height */
    r = sr_normalize_region_rect(11, 21, 114, 126, 1280, 800);
    assert(r.valid == true);
    assert(r.x == 11);
    assert(r.y == 21);
    assert(r.width == 102);
    assert(r.height == 104);
    assert(r.width % 2 == 0 && r.height % 2 == 0);
    assert(r.x + r.width <= 1280 && r.y + r.height <= 800);

    /* 5. Out-of-bounds clamping (negative origin and past screen edge) */
    r = sr_normalize_region_rect(-50, -30, 351, 251, 1280, 800);
    assert(r.valid == true);
    assert(r.x == 0);
    assert(r.y == 0);
    assert(r.width == 350);
    assert(r.height == 250);

    r = sr_normalize_region_rect(1000, 600, 1500, 950, 1280, 800);
    assert(r.valid == true);
    assert(r.x == 1000);
    assert(r.y == 600);
    assert(r.width == 280);
    assert(r.height == 200);
    assert(r.x + r.width <= 1280 && r.y + r.height <= 800);

    /* 6. Minimum 16x16 boundary, tiny, zero, and fully out-of-bounds drags */
    r = sr_normalize_region_rect(10, 10, 26, 26, 1280, 800);
    assert(r.valid == true);
    assert(r.width == 16 && r.height == 16);

    r = sr_normalize_region_rect(10, 10, 27, 27, 1280, 800);
    assert(r.valid == true);
    assert(r.width == 16 && r.height == 16);

    r = sr_normalize_region_rect(10, 10, 25, 30, 1280, 800);
    assert(r.valid == false);

    r = sr_normalize_region_rect(50, 50, 50, 50, 1280, 800);
    assert(r.valid == false);

    r = sr_normalize_region_rect(-100, -100, -10, -10, 1280, 800);
    assert(r.valid == false);

    r = sr_normalize_region_rect(1300, 900, 1500, 1100, 1280, 800);
    assert(r.valid == false);

    r = sr_normalize_region_rect(0, 0, 100, 100, 0, 0);
    assert(r.valid == false);

    r = sr_normalize_region_rect(0, 0, 100, 100, 12, 12);
    assert(r.valid == false);

    /* 7. Region string parsing: CSV and WxH+X+Y formats + edge clamping + malformed rejection */
    SrRegionRect parsed;
    assert(sr_parse_region_string("100,80,320,240", 1280, 800, &parsed) == true);
    assert(parsed.valid && parsed.x == 100 && parsed.y == 80 && parsed.width == 320 && parsed.height == 240);

    assert(sr_parse_region_string(" 321x241+101+81 ", 1280, 800, &parsed) == true);
    assert(parsed.valid && parsed.x == 101 && parsed.y == 81 && parsed.width == 320 && parsed.height == 240);

    assert(sr_parse_region_string("1100,600,400,400", 1280, 800, &parsed) == true);
    assert(parsed.valid && parsed.x == 1100 && parsed.y == 600 && parsed.width == 180 && parsed.height == 200);

    assert(sr_parse_region_string("  240x180+0+0  ", 1280, 800, &parsed) == true);
    assert(parsed.valid && parsed.x == 0 && parsed.y == 0 && parsed.width == 240 && parsed.height == 180);

    assert(sr_parse_region_string("10,10,16,16", 1280, 800, &parsed) == true);
    assert(parsed.valid && parsed.x == 10 && parsed.y == 10 && parsed.width == 16 && parsed.height == 16);

    assert(sr_parse_region_string(NULL, 1280, 800, &parsed) == false);
    assert(sr_parse_region_string("", 1280, 800, &parsed) == false);
    assert(sr_parse_region_string("not-a-region", 1280, 800, &parsed) == false);
    assert(sr_parse_region_string("0,0,0,0", 1280, 800, &parsed) == false);
    assert(sr_parse_region_string("0x100+0+0", 1280, 800, &parsed) == false);
    assert(sr_parse_region_string("10,10,15,20", 1280, 800, &parsed) == false);
    assert(sr_parse_region_string("100,80,10,10", 1280, 800, &parsed) == false);
    assert(sr_parse_region_string("100,80,-50,200", 1280, 800, &parsed) == false);
    assert(sr_parse_region_string("100,80,320,240,extra", 1280, 800, &parsed) == false);
    assert(sr_parse_region_string("100,80,320,240", 1280, 800, NULL) == false);
}

static void test_ffmpeg_argv_builders(void) {
    /* 1. X11 Window with System Audio + Mic + Cursor Hidden + Odd Dimensions */
    SrCaptureConfig x11_cfg = {
        .source          = SR_SOURCE_WINDOW,
        .system_audio    = true,
        .mic_audio       = true,
        .include_cursor  = false,
        .sink_monitor    = "alsa_output.analog.monitor",
        .mic_source      = "alsa_input.usb_mic",
        .x11_display     = ":0",
        .capture_x       = 100,
        .capture_y       = 50,
        .capture_width   = 1365, /* odd -> clamped to 1364 */
        .capture_height  = 769,  /* odd -> clamped to 768  */
        .output_mp4_path = "/tmp/out.mp4",
    };

    char **x11_argv = sr_build_x11_ffmpeg_argv(&x11_cfg);
    assert(x11_argv != NULL);
    assert(argv_contains_pair(x11_argv, "-nostats", "-loglevel"));
    assert(argv_contains_pair(x11_argv, "-loglevel", "error"));
    assert(argv_contains_pair(x11_argv, "-f", "x11grab"));
    assert(argv_contains_pair(x11_argv, "-draw_mouse", "0"));
    assert(argv_contains_pair(x11_argv, "-video_size", "1364x768"));
    assert(argv_contains_pair(x11_argv, "-i", ":0+100,50"));
    assert(argv_contains_pair(x11_argv, "-i", "alsa_output.analog.monitor"));
    assert(argv_contains_pair(x11_argv, "-i", "alsa_input.usb_mic"));
    assert(argv_contains(x11_argv, "[1:a][2:a]amix=inputs=2:duration=first:dropout_transition=2[aout]"));
    assert(argv_contains_pair(x11_argv, "-c:v", "libx264"));
    assert(argv_contains_pair(x11_argv, "-pix_fmt", "yuv420p"));
    assert(argv_contains_pair(x11_argv, "-c:a", "aac"));
    assert(argv_contains_pair(x11_argv, "-movflags", "+faststart"));
    assert(!argv_contains(x11_argv, "-shortest"));
    sr_free_argv(x11_argv);

    /* 2. X11 Rectangular Region with odd dims, negative clamping, and tiny-size clamping */
    SrCaptureConfig x11_reg = {
        .source          = SR_SOURCE_REGION,
        .system_audio    = false,
        .mic_audio       = false,
        .include_cursor  = true,
        .x11_display     = ":96",
        .capture_x       = 100,
        .capture_y       = 80,
        .capture_width   = 321,
        .capture_height  = 241,
        .output_mp4_path = "/tmp/region-x11.mp4",
    };
    char **x11_reg_argv = sr_build_x11_ffmpeg_argv(&x11_reg);
    assert(x11_reg_argv != NULL);
    assert(argv_contains_pair(x11_reg_argv, "-f", "x11grab"));
    assert(argv_contains_pair(x11_reg_argv, "-draw_mouse", "1"));
    assert(argv_contains_pair(x11_reg_argv, "-video_size", "320x240"));
    assert(argv_contains_pair(x11_reg_argv, "-i", ":96+100,80"));
    assert(argv_contains(x11_reg_argv, "-an"));
    sr_free_argv(x11_reg_argv);

    SrCaptureConfig x11_tiny = {
        .source          = SR_SOURCE_REGION,
        .system_audio    = false,
        .mic_audio       = false,
        .include_cursor  = false,
        .x11_display     = ":0",
        .capture_x       = -25,
        .capture_y       = -10,
        .capture_width   = 1,
        .capture_height  = 1,
        .output_mp4_path = "/tmp/region-tiny.mp4",
    };
    char **x11_tiny_argv = sr_build_x11_ffmpeg_argv(&x11_tiny);
    assert(x11_tiny_argv != NULL);
    assert(argv_contains_pair(x11_tiny_argv, "-video_size", "2x2"));
    assert(argv_contains_pair(x11_tiny_argv, "-i", ":0+0,0"));
    sr_free_argv(x11_tiny_argv);

    /* 3. Wayland Screen (silent, no crop filter) */
    SrCaptureConfig wl_cfg = {
        .source          = SR_SOURCE_SCREEN,
        .system_audio    = false,
        .mic_audio       = false,
        .include_cursor  = true,
        .output_mp4_path = "/tmp/wl.mp4",
    };
    char **wl_argv = sr_build_wayland_ffmpeg_argv(&wl_cfg);
    assert(wl_argv != NULL);
    assert(argv_contains_pair(wl_argv, "-nostats", "-loglevel"));
    assert(argv_contains_pair(wl_argv, "-loglevel", "error"));
    assert(argv_contains_pair(wl_argv, "-f", "matroska"));
    assert(argv_contains_pair(wl_argv, "-i", "pipe:0"));
    const char *wl_vf = argv_get_flag_value(wl_argv, "-vf");
    assert(wl_vf != NULL);
    assert(strstr(wl_vf, "crop=") == NULL);
    assert(strstr(wl_vf, "scale=trunc(iw/2)*2:trunc(ih/2)*2") != NULL);
    assert(argv_contains(wl_argv, "-an"));
    assert(!argv_contains(wl_argv, "-shortest"));
    sr_free_argv(wl_argv);

    /* 4. Wayland Rectangular Region (silent, odd dimensions clamped to even crop=W:H:X:Y) */
    SrCaptureConfig wl_reg_silent = {
        .source          = SR_SOURCE_REGION,
        .system_audio    = false,
        .mic_audio       = false,
        .include_cursor  = false,
        .capture_x       = 100,
        .capture_y       = 80,
        .capture_width   = 321,
        .capture_height  = 241,
        .output_mp4_path = "/tmp/wl-reg-silent.mp4",
    };
    char **wl_reg_argv = sr_build_wayland_ffmpeg_argv(&wl_reg_silent);
    assert(wl_reg_argv != NULL);
    assert(argv_contains_pair(wl_reg_argv, "-f", "matroska"));
    assert(argv_contains_pair(wl_reg_argv, "-i", "pipe:0"));
    const char *reg_vf = argv_get_flag_value(wl_reg_argv, "-vf");
    assert(reg_vf != NULL);
    assert(strstr(reg_vf, "crop=320:240:100:80") != NULL);
    assert(strstr(reg_vf, "scale=trunc(iw/2)*2:trunc(ih/2)*2") != NULL);
    assert(argv_contains(wl_reg_argv, "-an"));
    assert(!argv_contains(wl_reg_argv, "-shortest"));
    sr_free_argv(wl_reg_argv);

    /* 5. Wayland Rectangular Region with system audio only, mic only, and both system+mic */
    SrCaptureConfig wl_reg_sys = {
        .source          = SR_SOURCE_REGION,
        .system_audio    = true,
        .mic_audio       = false,
        .include_cursor  = true,
        .sink_monitor    = "pipewire.sink.monitor",
        .capture_x       = -15,
        .capture_y       = -5,
        .capture_width   = 401,
        .capture_height  = 301,
        .output_mp4_path = "/tmp/wl-reg-sys.mp4",
    };
    char **wl_sys_argv = sr_build_wayland_ffmpeg_argv(&wl_reg_sys);
    assert(wl_sys_argv != NULL);
    assert(count_occurrences(wl_sys_argv, "-f", "pulse") == 1);
    assert(argv_contains_pair(wl_sys_argv, "-i", "pipewire.sink.monitor"));
    assert(argv_contains_pair(wl_sys_argv, "-c:a", "aac"));
    assert(argv_contains(wl_sys_argv, "-shortest"));
    const char *sys_vf = argv_get_flag_value(wl_sys_argv, "-vf");
    assert(sys_vf != NULL && strstr(sys_vf, "crop=400:300:0:0") != NULL);
    sr_free_argv(wl_sys_argv);

    SrCaptureConfig wl_reg_both = {
        .source          = SR_SOURCE_REGION,
        .system_audio    = true,
        .mic_audio       = true,
        .include_cursor  = true,
        .sink_monitor    = "pipewire.sink.monitor",
        .mic_source      = "alsa_input.usb_mic",
        .capture_x       = 10,
        .capture_y       = 20,
        .capture_width   = 1,
        .capture_height  = 1,
        .output_mp4_path = "/tmp/wl-reg-both.mp4",
    };
    char **wl_both_argv = sr_build_wayland_ffmpeg_argv(&wl_reg_both);
    assert(wl_both_argv != NULL);
    assert(count_occurrences(wl_both_argv, "-f", "pulse") == 2);
    assert(argv_contains_pair(wl_both_argv, "-i", "pipewire.sink.monitor"));
    assert(argv_contains_pair(wl_both_argv, "-i", "alsa_input.usb_mic"));
    assert(argv_contains(wl_both_argv, "-filter_complex"));
    assert(argv_contains(wl_both_argv, "[1:a][2:a]amix=inputs=2:duration=first:dropout_transition=2[aout]"));
    assert(argv_contains(wl_both_argv, "-shortest"));
    assert(argv_contains_pair(wl_both_argv, "-map", "0:v"));
    assert(argv_contains_pair(wl_both_argv, "-map", "[aout]"));
    const char *both_vf = argv_get_flag_value(wl_both_argv, "-vf");
    assert(both_vf != NULL && strstr(both_vf, "crop=2:2:10:20") != NULL);
    sr_free_argv(wl_both_argv);

    /* 6. NULL safety */
    assert(sr_build_x11_ffmpeg_argv(NULL) == NULL);
    assert(sr_build_wayland_ffmpeg_argv(NULL) == NULL);
    sr_free_argv(NULL);
}

static void test_audio_probing_and_fallbacks(void) {
    const char *orig_path = getenv("PATH");
    const char *orig_rt   = getenv("XDG_RUNTIME_DIR");
    char saved_path[2048] = {0};
    char saved_rt[512]    = {0};
    if (orig_path) snprintf(saved_path, sizeof(saved_path), "%s", orig_path);
    if (orig_rt) snprintf(saved_rt, sizeof(saved_rt), "%s", orig_rt);

    char tmp_template[] = "/tmp/sr-audio-test-XXXXXX";
    char *tmp_dir = mkdtemp(tmp_template);
    assert(tmp_dir != NULL);

    char empty_bin[300];
    snprintf(empty_bin, sizeof(empty_bin), "%s/empty-bin", tmp_dir);
    assert(mkdir(empty_bin, 0755) == 0);

    char empty_sed[384];
    snprintf(empty_sed, sizeof(empty_sed), "%s/sed", empty_bin);
    if (access("/usr/bin/sed", X_OK) == 0) {
        assert(symlink("/usr/bin/sed", empty_sed) == 0);
    } else if (access("/bin/sed", X_OK) == 0) {
        assert(symlink("/bin/sed", empty_sed) == 0);
    }

    char mock_bin[300];
    snprintf(mock_bin, sizeof(mock_bin), "%s/mock-bin", tmp_dir);
    assert(mkdir(mock_bin, 0755) == 0);

    char mock_sed[384];
    snprintf(mock_sed, sizeof(mock_sed), "%s/sed", mock_bin);
    if (access("/usr/bin/sed", X_OK) == 0) {
        assert(symlink("/usr/bin/sed", mock_sed) == 0);
    } else if (access("/bin/sed", X_OK) == 0) {
        assert(symlink("/bin/sed", mock_sed) == 0);
    }

    char rt_dir[300];
    snprintf(rt_dir, sizeof(rt_dir), "%s/rt", tmp_dir);
    assert(mkdir(rt_dir, 0755) == 0);

    /* Case 1: No PulseAudio socket, no pactl -> safely unavailable, zero bogus 'default' monitor */
    setenv("XDG_RUNTIME_DIR", rt_dir, 1);
    setenv("PATH", empty_bin, 1);

    SrAudioDevices audio;
    sr_probe_audio_devices(&audio);
    assert(audio.pulse_available == false);
    assert(audio.has_sink_monitor == false);
    assert(audio.has_mic_source == false);
    assert(audio.default_sink_monitor[0] == '\0');
    assert(audio.default_mic_source[0] == '\0');
    assert(audio.mic_count == 1);
    assert(strcmp(audio.mic_labels[0], "No Microphone Detected") == 0);

    /* Case 2: pulse/native socket exists, but pactl is missing -> pulse_available=true, no bogus 'default' */
    char pulse_dir[384];
    snprintf(pulse_dir, sizeof(pulse_dir), "%s/pulse", rt_dir);
    assert(mkdir(pulse_dir, 0755) == 0);
    char pulse_sock[448];
    snprintf(pulse_sock, sizeof(pulse_sock), "%s/native", pulse_dir);
    write_exec_script(pulse_sock, "");

    sr_probe_audio_devices(&audio);
    assert(audio.pulse_available == true);
    assert(audio.has_sink_monitor == false);
    assert(audio.has_mic_source == false);
    assert(audio.default_sink_monitor[0] == '\0');

    /* Case 3: PipeWire-Pulse mock pactl with valid sink monitor + mic */
    char mock_pactl[384];
    snprintf(mock_pactl, sizeof(mock_pactl), "%s/pactl", mock_bin);
    write_exec_script(
        mock_pactl,
        "#!/bin/sh\n"
        "case \"$1 $2\" in\n"
        "  \"info \") echo \"Server Name: PulseAudio (on PipeWire 1.0.5)\" ;;\n"
        "  \"list short\")\n"
        "    echo \"42 alsa_output.pci.analog.monitor PipeWire s16le 2ch 48000Hz SUSPENDED\"\n"
        "    echo \"43 alsa_input.usb_headset.mono PipeWire s16le 1ch 48000Hz SUSPENDED\"\n"
        "    ;;\n"
        "  \"get-default-sink \") echo \"alsa_output.pci.analog\" ;;\n"
        "  \"get-default-source \") echo \"alsa_input.usb_headset.mono\" ;;\n"
        "esac\n"
    );
    setenv("PATH", mock_bin, 1);

    sr_probe_audio_devices(&audio);
    assert(audio.pulse_available == true);
    assert(audio.has_sink_monitor == true);
    assert(audio.has_mic_source == true);
    assert(strcmp(audio.default_sink_monitor, "alsa_output.pci.analog.monitor") == 0);
    assert(strcmp(audio.default_mic_source, "alsa_input.usb_headset.mono") == 0);
    assert(strcmp(audio.audio_server_label, "PipeWire (PulseAudio Sink Monitor)") == 0);
    assert(audio.mic_count == 1);

    /* Case 4: @DEFAULT_SINK@ and monitor-only source -> never uses .monitor as a mic */
    write_exec_script(
        mock_pactl,
        "#!/bin/sh\n"
        "case \"$1 $2\" in\n"
        "  \"info \") echo \"Server Name: PulseAudio\" ;;\n"
        "  \"list short\") echo \"10 alsa_output.hdmi.monitor PipeWire s16le 2ch 48000Hz IDLE\" ;;\n"
        "  \"get-default-sink \") echo \"@DEFAULT_SINK@\" ;;\n"
        "  \"get-default-source \") echo \"alsa_output.hdmi.monitor\" ;;\n"
        "esac\n"
    );

    sr_probe_audio_devices(&audio);
    assert(audio.pulse_available == true);
    assert(audio.has_sink_monitor == true);
    assert(strcmp(audio.default_sink_monitor, "alsa_output.hdmi.monitor") == 0);
    assert(strcmp(audio.audio_server_label, "PulseAudio") == 0);
    assert(audio.has_mic_source == false);
    assert(audio.default_mic_source[0] == '\0');
    assert(strcmp(audio.mic_labels[0], "No Microphone Detected") == 0);

    /* Restore environment & clean up temp dir */
    if (orig_path) setenv("PATH", saved_path, 1);
    else unsetenv("PATH");
    if (orig_rt) setenv("XDG_RUNTIME_DIR", saved_rt, 1);
    else unsetenv("XDG_RUNTIME_DIR");

    unlink(mock_pactl);
    unlink(mock_sed);
    unlink(empty_sed);
    unlink(pulse_sock);
    rmdir(pulse_dir);
    rmdir(rt_dir);
    rmdir(mock_bin);
    rmdir(empty_bin);
    rmdir(tmp_dir);
}

static void test_wayland_gstreamer_preflight(void) {
    const char *orig_path = getenv("PATH");
    char saved_path[2048] = {0};
    if (orig_path) snprintf(saved_path, sizeof(saved_path), "%s", orig_path);

    char tmp_template[] = "/tmp/sr-gst-test-XXXXXX";
    char *tmp_dir = mkdtemp(tmp_template);
    assert(tmp_dir != NULL);

    char empty_bin[300];
    snprintf(empty_bin, sizeof(empty_bin), "%s/empty", tmp_dir);
    assert(mkdir(empty_bin, 0755) == 0);

    char mock_bin[300];
    snprintf(mock_bin, sizeof(mock_bin), "%s/mock", tmp_dir);
    assert(mkdir(mock_bin, 0755) == 0);

    char err[256] = {0};

    /* 1. Missing gst-launch-1.0 */
    setenv("PATH", empty_bin, 1);
    assert(sr_check_wayland_gstreamer_ready(err, sizeof(err)) == false);
    assert(strstr(err, "gst-launch-1.0") != NULL);

    /* 2. Missing pipewiresrc plugin */
    char mock_gst_launch[384], mock_gst_inspect[384];
    snprintf(mock_gst_launch, sizeof(mock_gst_launch), "%s/gst-launch-1.0", mock_bin);
    snprintf(mock_gst_inspect, sizeof(mock_gst_inspect), "%s/gst-inspect-1.0", mock_bin);
    write_exec_script(mock_gst_launch, "#!/bin/sh\nexit 0\n");
    write_exec_script(
        mock_gst_inspect,
        "#!/bin/sh\n"
        "if [ \"$1\" = \"pipewiresrc\" ]; then exit 1; fi\n"
        "exit 0\n"
    );
    setenv("PATH", mock_bin, 1);
    err[0] = '\0';
    assert(sr_check_wayland_gstreamer_ready(err, sizeof(err)) == false);
    assert(strstr(err, "pipewiresrc") != NULL);

    /* 3. Missing matroskamux plugin */
    write_exec_script(
        mock_gst_inspect,
        "#!/bin/sh\n"
        "if [ \"$1\" = \"matroskamux\" ]; then exit 1; fi\n"
        "exit 0\n"
    );
    err[0] = '\0';
    assert(sr_check_wayland_gstreamer_ready(err, sizeof(err)) == false);
    assert(strstr(err, "matroskamux") != NULL);

    /* Restore PATH & verify host GStreamer readiness */
    if (orig_path) setenv("PATH", saved_path, 1);
    else unsetenv("PATH");

    unlink(mock_gst_launch);
    unlink(mock_gst_inspect);
    rmdir(mock_bin);
    rmdir(empty_bin);
    rmdir(tmp_dir);

    err[0] = '\0';
    assert(sr_check_wayland_gstreamer_ready(err, sizeof(err)) == true);
    assert(err[0] == '\0');
}

static void test_shortcuts_and_formatting(void) {
    char dur[32];
    sr_format_duration(-5, dur, sizeof(dur));
    assert(strcmp(dur, "00:00") == 0);
    sr_format_duration(59, dur, sizeof(dur));
    assert(strcmp(dur, "00:59") == 0);
    sr_format_duration(60, dur, sizeof(dur));
    assert(strcmp(dur, "01:00") == 0);
    sr_format_duration(65, dur, sizeof(dur));
    assert(strcmp(dur, "01:05") == 0);
    sr_format_duration(3599, dur, sizeof(dur));
    assert(strcmp(dur, "59:59") == 0);
    sr_format_duration(3600, dur, sizeof(dur));
    assert(strcmp(dur, "01:00:00") == 0);
    sr_format_duration(3661, dur, sizeof(dur));
    assert(strcmp(dur, "01:01:01") == 0);
    sr_format_duration(65, NULL, 0);
    sr_format_duration(65, dur, 0);

    char bbuf[32];
    sr_format_bytes(0, bbuf, sizeof(bbuf));
    assert(strcmp(bbuf, "0 B") == 0);
    sr_format_bytes(1, bbuf, sizeof(bbuf));
    assert(strcmp(bbuf, "1 B") == 0);
    sr_format_bytes(512, bbuf, sizeof(bbuf));
    assert(strcmp(bbuf, "512 B") == 0);
    sr_format_bytes(1023, bbuf, sizeof(bbuf));
    assert(strcmp(bbuf, "1023 B") == 0);
    sr_format_bytes(1024, bbuf, sizeof(bbuf));
    assert(strcmp(bbuf, "1.0 KB") == 0);
    sr_format_bytes(2048, bbuf, sizeof(bbuf));
    assert(strcmp(bbuf, "2.0 KB") == 0);
    sr_format_bytes(102399ULL, bbuf, sizeof(bbuf));
    assert(strcmp(bbuf, "100.0 KB") == 0);
    sr_format_bytes(102400ULL, bbuf, sizeof(bbuf));
    assert(strcmp(bbuf, "100 KB") == 0);
    sr_format_bytes(420ULL * 1024ULL, bbuf, sizeof(bbuf));
    assert(strcmp(bbuf, "420 KB") == 0);
    sr_format_bytes(1024ULL * 1024ULL - 1ULL, bbuf, sizeof(bbuf));
    assert(strcmp(bbuf, "1024 KB") == 0);
    sr_format_bytes(1024ULL * 1024ULL, bbuf, sizeof(bbuf));
    assert(strcmp(bbuf, "1.0 MB") == 0);
    sr_format_bytes((uint64_t)(12.4 * 1024.0 * 1024.0), bbuf, sizeof(bbuf));
    assert(strcmp(bbuf, "12.4 MB") == 0);
    sr_format_bytes(1024ULL * 1024ULL * 1024ULL, bbuf, sizeof(bbuf));
    assert(strcmp(bbuf, "1.00 GB") == 0);
    sr_format_bytes(2ULL * 1024ULL * 1024ULL * 1024ULL, bbuf, sizeof(bbuf));
    assert(strcmp(bbuf, "2.00 GB") == 0);
    char small_bbuf[4];
    sr_format_bytes(2048, small_bbuf, sizeof(small_bbuf));
    assert(strlen(small_bbuf) < sizeof(small_bbuf));
    sr_format_bytes(1024, NULL, 10);
    sr_format_bytes(1024, bbuf, 0);

    assert(strcmp(sr_capture_source_label(SR_SOURCE_SCREEN), "Entire Screen") == 0);
    assert(strcmp(sr_capture_source_label(SR_SOURCE_WINDOW), "App Window") == 0);
    assert(strcmp(sr_capture_source_label(SR_SOURCE_BROWSER), "Browser Tab / Window") == 0);
    assert(strcmp(sr_capture_source_label(SR_SOURCE_REGION), "Select Area") == 0);
    assert(strcmp(sr_capture_source_label((SrCaptureSource)-1), "Screen") == 0);
    assert(strcmp(sr_capture_source_label((SrCaptureSource)99), "Screen") == 0);

    char fname[128];
    sr_make_default_mp4_filename(SR_SOURCE_SCREEN, fname, sizeof(fname));
    assert(strncmp(fname, "screenrec-screen-", 17) == 0);
    assert(strstr(fname, ".mp4") != NULL);

    sr_make_default_mp4_filename(SR_SOURCE_WINDOW, fname, sizeof(fname));
    assert(strncmp(fname, "screenrec-window-", 17) == 0);
    assert(strstr(fname, ".mp4") != NULL);

    sr_make_default_mp4_filename(SR_SOURCE_BROWSER, fname, sizeof(fname));
    assert(strncmp(fname, "screenrec-tab-", 14) == 0);
    assert(strstr(fname, ".mp4") != NULL);

    sr_make_default_mp4_filename(SR_SOURCE_REGION, fname, sizeof(fname));
    assert(strncmp(fname, "screenrec-region-", 17) == 0);
    assert(strstr(fname, ".mp4") != NULL);

    SrShortcutConfig sc;
    sr_shortcuts_init_defaults(&sc);
    assert(sr_shortcuts_validate_no_duplicates(&sc) == true);

    char tmp_conf[128];
    snprintf(tmp_conf, sizeof(tmp_conf), "/tmp/sr-shortcuts-test-%u.conf", (unsigned)getpid());
    snprintf(sc.toggle_record, sizeof(sc.toggle_record), "F8");
    assert(sr_shortcuts_save(tmp_conf, &sc) == true);

    SrShortcutConfig loaded;
    assert(sr_shortcuts_load(tmp_conf, &loaded) == true);
    assert(strcmp(loaded.toggle_record, "F8") == 0);
    unlink(tmp_conf);

    /* Duplicate bindings and empty bindings must be rejected on save & load */
    snprintf(loaded.toggle_pause, sizeof(loaded.toggle_pause), "f8");
    assert(sr_shortcuts_validate_no_duplicates(&loaded) == false);
    assert(sr_shortcuts_save(tmp_conf, &loaded) == false);

    FILE *dup_fp = fopen(tmp_conf, "w");
    assert(dup_fp != NULL);
    fputs("toggle_record=F7\ntoggle_pause=f7\n", dup_fp);
    fclose(dup_fp);
    assert(sr_shortcuts_load(tmp_conf, &loaded) == false);
    assert(strcmp(loaded.toggle_record, "F9") == 0);
    unlink(tmp_conf);

    loaded.toggle_pause[0] = '\0';
    assert(sr_shortcuts_validate_no_duplicates(&loaded) == false);
    assert(sr_shortcuts_validate_no_duplicates(NULL) == false);
    assert(sr_shortcuts_load("/tmp/nonexistent-screenrec-shortcuts.conf", &loaded) == false);
}

static void test_upfront_source_and_tray_helpers(void) {
    /* 1. sr_parse_xwininfo_output */
    const char *sample_xwin =
        "\n"
        "xwininfo: Window id: 0x3a00007 \"Mozilla Firefox\"\n"
        "\n"
        "  Absolute upper-left X:  120\n"
        "  Absolute upper-left Y:  84\n"
        "  Width: 1025\n"
        "  Height: 769\n";
    SrWindowEntry win;
    assert(sr_parse_xwininfo_output(sample_xwin, &win) == true);
    assert(win.window_id == 0x3a00007UL);
    assert(strcmp(win.title, "Mozilla Firefox") == 0);
    assert(win.x == 120);
    assert(win.y == 84);
    assert(win.width == 1024);
    assert(win.height == 768);
    assert(win.is_browser == true);

    /* Negative origin clamps to 0; non-browser title sets is_browser=false */
    const char *sample_neg =
        "xwininfo: Window id: 0x120001 \"Terminal\"\n"
        "  Absolute upper-left X:  -12\n"
        "  Absolute upper-left Y:  -4\n"
        "  Width: 640\n"
        "  Height: 480\n";
    assert(sr_parse_xwininfo_output(sample_neg, &win) == true);
    assert(win.x == 0);
    assert(win.y == 0);
    assert(win.width == 640);
    assert(win.height == 480);
    assert(win.is_browser == false);

    /* Too-small, missing dimensions, and NULL inputs must be rejected */
    const char *sample_tiny =
        "xwininfo: Window id: 0x100 \"Tiny\"\n"
        "  Absolute upper-left X:  0\n"
        "  Absolute upper-left Y:  0\n"
        "  Width: 10\n"
        "  Height: 10\n";
    assert(sr_parse_xwininfo_output(sample_tiny, &win) == false);
    assert(sr_parse_xwininfo_output("xwininfo: Window id: 0x100 \"NoDims\"\n", &win) == false);
    assert(sr_parse_xwininfo_output("", &win) == false);
    assert(sr_parse_xwininfo_output(NULL, &win) == false);
    assert(sr_parse_xwininfo_output(sample_xwin, NULL) == false);

    /* 2. sr_format_source_ready_summary */
    char sum[256];
    sr_format_source_ready_summary(SR_PROTO_WAYLAND, SR_SOURCE_SCREEN, true, "1920x1080", sum, sizeof(sum));
    assert(strstr(sum, "Ready") != NULL);
    assert(strstr(sum, "Entire Screen") != NULL);
    assert(strstr(sum, "1920x1080") != NULL);

    sr_format_source_ready_summary(SR_PROTO_X11, SR_SOURCE_WINDOW, true, NULL, sum, sizeof(sum));
    assert(strstr(sum, "Ready") != NULL);
    assert(strstr(sum, "App Window") != NULL);

    sr_format_source_ready_summary(SR_PROTO_WAYLAND, SR_SOURCE_BROWSER, false, NULL, sum, sizeof(sum));
    assert(strstr(sum, "Pending") != NULL);
    assert(strstr(sum, "Browser Tab / Window") != NULL);

    sr_format_source_ready_summary(SR_PROTO_X11, SR_SOURCE_REGION, false, "canceled", sum, sizeof(sum));
    assert(strstr(sum, "Not selected") != NULL);
    assert(strstr(sum, "canceled") != NULL);

    sr_format_source_ready_summary(SR_PROTO_X11, SR_SOURCE_SCREEN, true, "ok", NULL, 10);
    sr_format_source_ready_summary(SR_PROTO_X11, SR_SOURCE_SCREEN, true, "ok", sum, 0);

    /* 3. sr_format_tray_tooltip */
    char tip[256];
    sr_format_tray_tooltip(false, false, SR_SOURCE_SCREEN, 0, tip, sizeof(tip));
    assert(strstr(tip, "Ready") != NULL);
    assert(strstr(tip, "Entire Screen") != NULL);

    sr_format_tray_tooltip(true, false, SR_SOURCE_WINDOW, 65, tip, sizeof(tip));
    assert(strstr(tip, "Recording") != NULL);
    assert(strstr(tip, "App Window") != NULL);
    assert(strstr(tip, "01:05") != NULL);

    sr_format_tray_tooltip(true, true, SR_SOURCE_REGION, 125, tip, sizeof(tip));
    assert(strstr(tip, "Paused") != NULL);
    assert(strstr(tip, "Select Area") != NULL);
    assert(strstr(tip, "02:05") != NULL);

    sr_format_tray_tooltip(true, false, SR_SOURCE_SCREEN, 10, NULL, 10);
    sr_format_tray_tooltip(true, false, SR_SOURCE_SCREEN, 10, tip, 0);

    /* 4. Extended edge cases for sr_parse_xwininfo_output (browsers, boundaries, quotes, hex) */
    const char *browser_variants[] = {
        "xwininfo: Window id: 0XABCDEF \"Doc \\\"Draft\\\" - Chromium\"\n"
        "  Absolute upper-left X:  10\n  Absolute upper-left Y:  20\n  Width: 17\n  Height: 17\n",
        "xwininfo: Window id: 0x201 \"Google Chrome\"\n"
        "  Absolute upper-left X:  0\n  Absolute upper-left Y:  0\n  Width: 800\n  Height: 600\n",
        "xwininfo: Window id: 0x202 \"Brave\"\n"
        "  Absolute upper-left X:  5\n  Absolute upper-left Y:  5\n  Width: 640\n  Height: 480\n",
        "xwininfo: Window id: 0x203 \"Microsoft Edge\"\n"
        "  Absolute upper-left X:  5\n  Absolute upper-left Y:  5\n  Width: 640\n  Height: 480\n",
    };
    for (size_t i = 0; i < sizeof(browser_variants) / sizeof(browser_variants[0]); i++) {
        assert(sr_parse_xwininfo_output(browser_variants[i], &win) == true);
        assert(win.is_browser == true);
        assert(win.width % 2 == 0 && win.height % 2 == 0);
    }
    assert(sr_parse_xwininfo_output(browser_variants[0], &win) == true);
    assert(win.window_id == 0xABCDEFUL);
    assert(win.width == 16 && win.height == 16);
    assert(strstr(win.title, "Chromium") != NULL);

    /* Exact 16x16 boundary succeeds; 15x16, 16x15, and 1x1 fail */
    assert(sr_parse_xwininfo_output(
        "xwininfo: Window id: 0x300 \"VS Code\"\n"
        "  Absolute upper-left X:  -50\n  Absolute upper-left Y:  -10\n  Width: 16\n  Height: 16\n",
        &win
    ) == true);
    assert(win.x == 0 && win.y == 0 && win.width == 16 && win.height == 16 && win.is_browser == false);
    assert(sr_parse_xwininfo_output(
        "xwininfo: Window id: 0x301 \"BadW\"\n  Absolute upper-left X:  0\n  Absolute upper-left Y:  0\n  Width: 15\n  Height: 16\n",
        &win
    ) == false);
    assert(sr_parse_xwininfo_output(
        "xwininfo: Window id: 0x302 \"BadH\"\n  Absolute upper-left X:  0\n  Absolute upper-left Y:  0\n  Width: 16\n  Height: 15\n",
        &win
    ) == false);
    assert(sr_parse_xwininfo_output(
        "xwininfo: Window id: 0x303 \"Tiny\"\n  Absolute upper-left X:  0\n  Absolute upper-left Y:  0\n  Width: 1\n  Height: 1\n",
        &win
    ) == false);

    /* 5. Extended edge cases for sr_format_source_ready_summary across protocols, empty detail & truncation */
    SrDisplayProtocol protos[3] = { SR_PROTO_X11, SR_PROTO_WAYLAND, SR_PROTO_HEADLESS };
    SrCaptureSource srcs[4] = { SR_SOURCE_SCREEN, SR_SOURCE_WINDOW, SR_SOURCE_BROWSER, SR_SOURCE_REGION };
    for (int p = 0; p < 3; p++) {
        for (int s = 0; s < 4; s++) {
            const char *lbl = sr_capture_source_label(srcs[s]);
            sr_format_source_ready_summary(protos[p], srcs[s], true, "", sum, sizeof(sum));
            assert(strstr(sum, "Ready") != NULL);
            assert(strstr(sum, lbl) != NULL);

            sr_format_source_ready_summary(protos[p], srcs[s], false, "", sum, sizeof(sum));
            assert(strstr(sum, "Pending") != NULL);
            assert(strstr(sum, lbl) != NULL);

            sr_format_source_ready_summary(protos[p], srcs[s], false, "picked canceled", sum, sizeof(sum));
            assert(strstr(sum, "Not selected") != NULL);
            assert(strstr(sum, "picked canceled") != NULL);
        }
    }
    char small_sum[8];
    sr_format_source_ready_summary(SR_PROTO_WAYLAND, SR_SOURCE_SCREEN, true, "1920x1080", small_sum, sizeof(small_sum));
    assert(strlen(small_sum) < sizeof(small_sum));

    /* 6. Extended edge cases for sr_format_tray_tooltip & SrMonitorEntry */
    sr_format_tray_tooltip(false, true, SR_SOURCE_BROWSER, 99, tip, sizeof(tip));
    assert(strstr(tip, "Ready") != NULL);
    assert(strstr(tip, "Paused") == NULL);

    sr_format_tray_tooltip(true, false, SR_SOURCE_SCREEN, -10, tip, sizeof(tip));
    assert(strstr(tip, "Recording") != NULL);
    assert(strstr(tip, "00:00") != NULL);

    sr_format_tray_tooltip(true, true, SR_SOURCE_BROWSER, 3661, tip, sizeof(tip));
    assert(strstr(tip, "Paused") != NULL);
    assert(strstr(tip, "Browser Tab / Window") != NULL);
    assert(strstr(tip, "01:01:01") != NULL);

    char small_tip[8];
    sr_format_tray_tooltip(true, false, SR_SOURCE_SCREEN, 42, small_tip, sizeof(small_tip));
    assert(strlen(small_tip) < sizeof(small_tip));

    SrMonitorEntry mon = { .index = 1, .x = 1920, .y = 0, .width = 2560, .height = 1440, .name = "DP-1" };
    assert(mon.index == 1 && mon.x == 1920 && mon.width == 2560 && strcmp(mon.name, "DP-1") == 0);
}

int main(void) {
    test_display_detection();
    test_region_normalization_and_parsing();
    test_ffmpeg_argv_builders();
    test_audio_probing_and_fallbacks();
    test_wayland_gstreamer_preflight();
    test_shortcuts_and_formatting();
    test_upfront_source_and_tray_helpers();
    printf("[OK] All native C11 core unit tests passed.\n");
    return 0;
}
