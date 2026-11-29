#define _DEFAULT_SOURCE
#define _POSIX_C_SOURCE 200809L
#include "core.h"
#include "wayland_portal.h"

#include <cairo.h>
#include <errno.h>
#include <fcntl.h>
#include <gdk/gdk.h>
#include <glib-unix.h>
#include <gtk/gtk.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <sys/types.h>
#include <sys/wait.h>
#include <unistd.h>

#ifdef GDK_WINDOWING_X11
#include <X11/Xlib.h>
#include <X11/keysym.h>
#include <gdk/gdkx.h>
#endif

#ifdef GDK_WINDOWING_WAYLAND
#include <gdk/gdkwayland.h>
#endif

typedef enum {
    APP_STATE_IDLE = 0,
    APP_STATE_COUNTDOWN,
    APP_STATE_RECORDING,
    APP_STATE_PAUSED,
    APP_STATE_FINALIZING
} AppRecordingState;

typedef struct {
    SrDisplayInfo     display_info;
    SrAudioDevices    audio_info;
    SrShortcutConfig  shortcuts;
    char              shortcuts_path[512];

    AppRecordingState state;
    SrCaptureSource   source;
    bool              system_audio;
    bool              mic_audio;
    bool              include_cursor;
    int               countdown_seconds;
    int               countdown_remaining;
    guint             countdown_source_id;
    bool              has_unsaved_recording;
    uint64_t          unsaved_mp4_bytes;
    int               unsaved_duration_seconds;
    SrRegionRect      selected_region;
    SrRegionRect      cli_test_region;

    SrWindowEntry     windows[64];
    int               window_count;
    int               filtered_indices[64];
    int               filtered_count;

    /* Active capture subprocesses */
    GPid                  ffmpeg_pid;
    int                   ffmpeg_stdin_fd;
    int                   ff_stderr_fd;
    guint                 ff_stderr_watch_id;
    guint                 ff_watch_id;
    GPid                  gst_pid;
    int                   gst_stderr_fd;
    guint                 gst_stderr_watch_id;
    guint                 gst_watch_id;
    GPid                  audio_keepalive_pid;
    guint                 finalize_watchdog_id;
    guint                 finalize_nudge_id;
    int                   finalize_ticks;
    SrWaylandPortalStream active_portal;
    char                  last_capture_error[512];
    int                   elapsed_seconds;
    guint                 timer_source_id;
    char                  temp_mp4_path[512];
    char                  last_saved_mp4_path[512];

    /* GTK3 Widgets */
    GtkWidget        *window;
    GtkWidget        *header_bar;
    GtkWidget        *timer_label;
    GtkWidget        *btn_win_minimize;
    GtkWidget        *btn_win_restore;
    GtkWidget        *btn_win_maximize;
    GtkWidget        *btn_win_close;
    bool              is_maximized;
    GtkWidget        *display_badge_label;
    GtkWidget        *display_detail_label;
    GtkWidget        *display_detail_revealer;
    GtkWidget        *btn_display_details;
    GtkWidget        *workflow_step_label;

    GtkWidget        *btn_src_screen;
    GtkWidget        *btn_src_window;
    GtkWidget        *btn_src_browser;
    GtkWidget        *btn_src_region;
    GtkWidget        *window_picker_box;
    GtkWidget        *window_combo;
    GtkWidget        *window_refresh_btn;
    GtkWidget        *window_hint_label;
    GtkWidget        *region_picker_box;
    GtkWidget        *region_summary_label;
    GtkWidget        *btn_pick_region;
    GtkWidget        *btn_clear_region;

    GtkWidget        *chk_sys_audio;
    GtkWidget        *chk_mic_audio;
    GtkWidget        *mic_combo;
    GtkWidget        *chk_cursor;
    GtkWidget        *chk_countdown;

    GtkWidget        *lbl_sys_shortcut;
    GtkWidget        *lbl_mic_shortcut;
    GtkWidget        *lbl_cur_shortcut;

    GtkWidget        *btn_record;
    GtkWidget        *btn_pause;
    GtkWidget        *status_label;
    GtkWidget        *saved_box;
    GtkWidget        *saved_path_label;
    GtkWidget        *btn_save_again;
    GtkWidget        *btn_discard_temp;
    GtkWidget        *btn_play_saved;
    GtkWidget        *btn_open_folder;

#ifdef GDK_WINDOWING_X11
    int               x11_keycode_record;
    unsigned int      x11_mods_record;
    int               x11_keycode_pause;
    unsigned int      x11_mods_pause;
#endif
} ScreenRecApp;

static void start_or_stop_recording(ScreenRecApp *app);
static void pause_or_resume_recording(ScreenRecApp *app);
static void update_ui_state(ScreenRecApp *app);
static void cancel_countdown(ScreenRecApp *app, bool show_canceled_status);
static gboolean on_countdown_tick(gpointer user_data);
static bool launch_recording_pipeline(ScreenRecApp *app);
static void on_countdown_toggled(GtkToggleButton *b, gpointer user_data);
static void on_display_details_toggled(GtkToggleButton *b, gpointer user_data);
static void on_save_again_clicked(GtkButton *b, gpointer user_data);
static void on_discard_temp_clicked(GtkButton *b, gpointer user_data);
static void on_play_saved_clicked(GtkButton *b, gpointer user_data);

static const char *APP_CSS =
    "window { background-color: #f8fafc; }"
    ".sr-card { background-color: #ffffff; border: 1px solid #e2e8f0; border-radius: 10px; padding: 12px 14px; }"
    ".sr-banner { background-color: #ffffff; border: 1px solid #cbd5e1; border-radius: 10px; padding: 8px 12px; }"
    ".sr-title { font-weight: 700; font-size: 15px; color: #0f172a; }"
    ".sr-section { font-weight: 700; font-size: 12px; color: #334155; }"
    ".sr-muted { font-size: 12px; color: #64748b; }"
    ".sr-mono { font-family: monospace; font-weight: 700; font-size: 13px; color: #0f172a; }"
    ".sr-kbd { font-family: monospace; font-size: 11px; color: #334155; background: #f1f5f9; border: 1px solid #cbd5e1; border-radius: 4px; padding: 2px 7px; }"
    ".sr-seg-btn { background-image: none; background-color: #f1f5f9; color: #334155; font-weight: 600; font-size: 12px; border: 1px solid #cbd5e1; border-radius: 7px; padding: 7px 10px; }"
    ".sr-seg-btn:hover { background-color: #e2e8f0; }"
    ".sr-seg-btn:checked { background-image: none; background-color: #0f172a; color: #ffffff; border-color: #0f172a; }"
    ".sr-rec-btn { background-image: none; background-color: #dc2626; color: #ffffff; font-weight: 700; border-radius: 8px; padding: 9px 14px; border: none; }"
    ".sr-rec-btn:hover { background-color: #b91c1c; }"
    ".sr-stop-btn { background-image: none; background-color: #0f172a; color: #ffffff; font-weight: 700; border-radius: 8px; padding: 9px 14px; border: none; }"
    ".sr-win-btn { background-image: none; background-color: #f1f5f9; color: #1e293b; border: 1px solid #cbd5e1; border-radius: 6px; padding: 0; min-width: 28px; min-height: 28px; }"
    ".sr-win-btn:hover { background-color: #e2e8f0; border-color: #94a3b8; }"
    ".sr-win-btn-active { background-color: #e2e8f0; border-color: #64748b; }"
    ".sr-win-close-btn:hover { background-image: none; background-color: #dc2626; border-color: #dc2626; color: #ffffff; }";

static void format_accel_human(const char *accel, char *out, size_t out_sz) {
    guint keyval = 0;
    GdkModifierType mods = 0;
    gtk_accelerator_parse(accel ? accel : "", &keyval, &mods);
    if (keyval != 0) {
        gchar *pretty = gtk_accelerator_get_label(keyval, mods);
        if (pretty && pretty[0]) {
            snprintf(out, out_sz, "%s", pretty);
            g_free(pretty);
            return;
        }
        g_free(pretty);
    }
    snprintf(out, out_sz, "%s", accel ? accel : "");
}

static void on_main_window_destroy(GtkWidget *w, gpointer data) {
    (void)w;
    (void)data;
    if (gtk_main_level() > 0) {
        gtk_main_quit();
    }
}

static void ensure_parent_dir(const char *filepath) {
    char tmp[512];
    snprintf(tmp, sizeof(tmp), "%s", filepath);
    char *slash = strrchr(tmp, '/');
    if (slash && slash != tmp) {
        *slash = '\0';
        g_mkdir_with_parents(tmp, 0755);
    }
}

static void refine_display_with_gdk(SrDisplayInfo *info) {
    GdkDisplay *dpy = gdk_display_get_default();
    if (!dpy || !info) return;

#ifdef GDK_WINDOWING_WAYLAND
    if (GDK_IS_WAYLAND_DISPLAY(dpy)) {
        info->protocol = SR_PROTO_WAYLAND;
        snprintf(
            info->label,
            sizeof(info->label),
            "%s",
            info->has_xwayland ? "Wayland (with XWayland)" : "Wayland"
        );
        snprintf(info->backend, sizeof(info->backend), "xdg-desktop-portal + PipeWire ScreenCast");
        if (!info->detected_via[0]) {
            snprintf(info->detected_via, sizeof(info->detected_via), "GDK Wayland Display Backend");
        }
        return;
    }
#endif

#ifdef GDK_WINDOWING_X11
    if (GDK_IS_X11_DISPLAY(dpy)) {
        /* Note: if running under XWayland while Wayland socket is active, keep Wayland protocol
           so portal ScreenCast captures the real Wayland compositor instead of black X11 root! */
        if (info->protocol != SR_PROTO_WAYLAND) {
            info->protocol = SR_PROTO_X11;
            snprintf(info->label, sizeof(info->label), "X11 (X.Org Server)");
            snprintf(info->backend, sizeof(info->backend), "X11 Composite / FFmpeg x11grab");
            const char *gname = gdk_display_get_name(dpy);
            if (gname && gname[0]) {
                snprintf(info->x11_display, sizeof(info->x11_display), "%s", gname);
            }
        }
    }
#endif
}

static void refresh_x11_window_list(ScreenRecApp *app) {
    gtk_combo_box_text_remove_all(GTK_COMBO_BOX_TEXT(app->window_combo));
    app->filtered_count = 0;

    if (app->display_info.protocol != SR_PROTO_X11) {
        return;
    }

    app->window_count = sr_list_x11_windows(app->display_info.x11_display, app->windows, 64);
    bool want_browser_only = (app->source == SR_SOURCE_BROWSER);

    for (int i = 0; i < app->window_count; i++) {
        if (want_browser_only && !app->windows[i].is_browser) continue;
        char entry[320];
        snprintf(
            entry,
            sizeof(entry),
            "%s (%dx%d)",
            app->windows[i].title,
            app->windows[i].width,
            app->windows[i].height
        );
        gtk_combo_box_text_append_text(GTK_COMBO_BOX_TEXT(app->window_combo), entry);
        app->filtered_indices[app->filtered_count++] = i;
    }

    if (app->filtered_count == 0) {
        gtk_combo_box_text_append_text(
            GTK_COMBO_BOX_TEXT(app->window_combo),
            want_browser_only
                ? "Click browser window interactively on Start (xwininfo)"
                : "Click application window interactively on Start (xwininfo)"
        );
    }
    gtk_combo_box_set_active(GTK_COMBO_BOX(app->window_combo), 0);
}

static bool pick_window_via_xwininfo(int *out_x, int *out_y, int *out_w, int *out_h) {
    FILE *fp = popen("xwininfo 2>/dev/null", "r");
    if (!fp) return false;
    int ax = 0, ay = 0, w = 0, h = 0;
    char line[256];
    while (fgets(line, sizeof(line), fp)) {
        sscanf(line, " Absolute upper-left X: %d", &ax);
        sscanf(line, " Absolute upper-left Y: %d", &ay);
        sscanf(line, " Width: %d", &w);
        sscanf(line, " Height: %d", &h);
    }
    int rc = pclose(fp);
    if (rc != 0 || w < 16 || h < 16) return false;
    *out_x = ax < 0 ? 0 : ax;
    *out_y = ay < 0 ? 0 : ay;
    *out_w = (w / 2) * 2;
    *out_h = (h / 2) * 2;
    return true;
}

static void get_primary_screen_geometry_ex(
    int *out_mon_x,
    int *out_mon_y,
    int *out_logical_w,
    int *out_logical_h,
    int *out_scale
) {
    int mx = 0, my = 0, lw = 1280, lh = 720, sc = 1;
    GdkDisplay *dpy = gdk_display_get_default();
    if (dpy && gdk_display_get_n_monitors(dpy) > 0) {
        GdkMonitor *mon = gdk_display_get_monitor(dpy, 0);
        if (mon) {
            GdkRectangle rect;
            gdk_monitor_get_geometry(mon, &rect);
            int s = gdk_monitor_get_scale_factor(mon);
            if (s < 1) s = 1;
            if (rect.width > 0 && rect.height > 0) {
                mx = rect.x;
                my = rect.y;
                lw = rect.width;
                lh = rect.height;
                sc = s;
            }
        }
    }
    if (out_mon_x) *out_mon_x = mx;
    if (out_mon_y) *out_mon_y = my;
    if (out_logical_w) *out_logical_w = lw;
    if (out_logical_h) *out_logical_h = lh;
    if (out_scale) *out_scale = sc;
}

static void get_primary_screen_geometry(int *out_w, int *out_h) {
    int lw = 1280, lh = 720, sc = 1;
    get_primary_screen_geometry_ex(NULL, NULL, &lw, &lh, &sc);
    *out_w = ((lw * sc) / 2) * 2;
    *out_h = ((lh * sc) / 2) * 2;
}

static void close_fd_safe(int *fd_ptr) {
    if (fd_ptr && *fd_ptr >= 0) {
        close(*fd_ptr);
        *fd_ptr = -1;
    }
}

static void remove_source_safe(guint *id_ptr) {
    if (id_ptr && *id_ptr != 0) {
        g_source_remove(*id_ptr);
        *id_ptr = 0;
    }
}

static void extract_last_nonempty_line(const char *raw, char *out_buf, size_t out_sz) {
    if (!raw || !raw[0] || !out_buf || out_sz == 0) return;

    char copy[4096];
    size_t rlen = strlen(raw);
    if (rlen >= sizeof(copy)) rlen = sizeof(copy) - 1;
    memcpy(copy, raw, rlen);
    copy[rlen] = '\0';

    char *last = NULL;
    char *p = copy;
    while (*p) {
        while (*p == '\r' || *p == '\n') p++;
        if (!*p) break;
        char *line = p;
        while (*p && *p != '\r' && *p != '\n') p++;
        if (*p) {
            *p = '\0';
            p++;
        }
        while (*line == ' ' || *line == '\t') line++;
        if (*line) last = line;
    }
    if (last && last[0]) {
        size_t len = strlen(last);
        if (len >= out_sz) len = out_sz - 1;
        memcpy(out_buf, last, len);
        out_buf[len] = '\0';
    }
}

static void drain_fd_last_line(int *fd_ptr, char *out_buf, size_t out_sz) {
    if (!fd_ptr || *fd_ptr < 0) return;
    int fd = *fd_ptr;
    *fd_ptr = -1;

    int flags = fcntl(fd, F_GETFL, 0);
    if (flags >= 0) {
        fcntl(fd, F_SETFL, flags | O_NONBLOCK);
    }

    char raw[4096];
    size_t total = 0;
    ssize_t n;
    while (total + 1 < sizeof(raw) && (n = read(fd, raw + total, sizeof(raw) - 1 - total)) > 0) {
        total += (size_t)n;
    }
    close(fd);
    raw[total] = '\0';

    if (total > 0) {
        extract_last_nonempty_line(raw, out_buf, out_sz);
    }
}

static gboolean on_stderr_fd_ready(gint fd, GIOCondition cond, gpointer user_data) {
    ScreenRecApp *app = (ScreenRecApp *)user_data;
    char buf[4096];
    bool eof = false;

    while (1) {
        ssize_t n = read(fd, buf, sizeof(buf) - 1);
        if (n > 0) {
            buf[n] = '\0';
            extract_last_nonempty_line(buf, app->last_capture_error, sizeof(app->last_capture_error));
        } else if (n == 0) {
            eof = true;
            break;
        } else {
            if (errno != EAGAIN && errno != EWOULDBLOCK) {
                eof = true;
            }
            break;
        }
    }

    if (eof || (cond & (G_IO_HUP | G_IO_ERR | G_IO_NVAL))) {
        if (fd == app->ff_stderr_fd) {
            app->ff_stderr_watch_id = 0;
        } else if (fd == app->gst_stderr_fd) {
            app->gst_stderr_watch_id = 0;
        }
        return G_SOURCE_REMOVE;
    }
    return G_SOURCE_CONTINUE;
}

static void attach_stderr_watch(ScreenRecApp *app, int fd, guint *watch_id_out) {
    if (fd < 0 || !watch_id_out) return;
    int flags = fcntl(fd, F_GETFL, 0);
    if (flags >= 0) {
        fcntl(fd, F_SETFL, flags | O_NONBLOCK);
    }
    *watch_id_out = g_unix_fd_add(fd, G_IO_IN | G_IO_HUP | G_IO_ERR, on_stderr_fd_ready, app);
}

static void start_audio_keepalive(ScreenRecApp *app, const char *sink_monitor) {
    if (!app || app->audio_keepalive_pid > 0 || !sink_monitor || !sink_monitor[0]) return;
    const char *suffix = ".monitor";
    size_t slen = strlen(sink_monitor);
    size_t mlen = strlen(suffix);
    if (slen <= mlen || strcmp(sink_monitor + slen - mlen, suffix) != 0) {
        return;
    }

    char sink_name[192];
    size_t base_len = slen - mlen;
    if (base_len >= sizeof(sink_name)) base_len = sizeof(sink_name) - 1;
    memcpy(sink_name, sink_monitor, base_len);
    sink_name[base_len] = '\0';

    char dev_arg[224];
    snprintf(dev_arg, sizeof(dev_arg), "--device=%s", sink_name);

    char *ka_argv[] = {
        "pacat",
        "--playback",
        dev_arg,
        "--raw",
        "--format=s16le",
        "--rate=48000",
        "--channels=2",
        "--latency-msec=100",
        "/dev/zero",
        NULL
    };

    GPid pid = 0;
    if (g_spawn_async(
            NULL,
            ka_argv,
            NULL,
            G_SPAWN_SEARCH_PATH | G_SPAWN_STDOUT_TO_DEV_NULL | G_SPAWN_STDERR_TO_DEV_NULL,
            NULL,
            NULL,
            &pid,
            NULL
        )) {
        app->audio_keepalive_pid = pid;
        g_usleep(25000);
    }
}

static void stop_audio_keepalive(ScreenRecApp *app) {
    if (!app || app->audio_keepalive_pid <= 0) return;
    GPid pid = app->audio_keepalive_pid;
    app->audio_keepalive_pid = 0;
    kill(pid, SIGTERM);
    g_spawn_close_pid(pid);
}

#ifdef GDK_WINDOWING_X11
static int ignore_x11_grab_error(Display *d, XErrorEvent *e) {
    (void)d;
    (void)e;
    return 0;
}

static unsigned int gdk_mods_to_x11_mask(GdkModifierType mods) {
    unsigned int mask = 0;
    if (mods & GDK_SHIFT_MASK) mask |= ShiftMask;
    if (mods & GDK_CONTROL_MASK) mask |= ControlMask;
    if (mods & GDK_MOD1_MASK) mask |= Mod1Mask;
    if (mods & GDK_SUPER_MASK) mask |= Mod4Mask;
    return mask;
}

static void register_x11_global_hotkeys(ScreenRecApp *app) {
    GdkDisplay *gdpy = gdk_display_get_default();
    if (!gdpy || !GDK_IS_X11_DISPLAY(gdpy)) return;

    Display *xdpy = GDK_DISPLAY_XDISPLAY(gdpy);
    Window xroot  = DefaultRootWindow(xdpy);

    int (*old_handler)(Display *, XErrorEvent *) = XSetErrorHandler(ignore_x11_grab_error);
    XUngrabKey(xdpy, AnyKey, AnyModifier, xroot);

    const unsigned int lock_variants[4] = { 0, LockMask, Mod2Mask, LockMask | Mod2Mask };

    guint keyval = 0;
    GdkModifierType mods = 0;
    gtk_accelerator_parse(app->shortcuts.toggle_record, &keyval, &mods);
    if (keyval != 0) {
        app->x11_keycode_record = XKeysymToKeycode(xdpy, (KeySym)keyval);
        app->x11_mods_record    = gdk_mods_to_x11_mask(mods);
        if (app->x11_keycode_record != 0) {
            for (int i = 0; i < 4; i++) {
                XGrabKey(
                    xdpy,
                    app->x11_keycode_record,
                    app->x11_mods_record | lock_variants[i],
                    xroot,
                    True,
                    GrabModeAsync,
                    GrabModeAsync
                );
            }
        }
    }

    gtk_accelerator_parse(app->shortcuts.toggle_pause, &keyval, &mods);
    if (keyval != 0) {
        app->x11_keycode_pause = XKeysymToKeycode(xdpy, (KeySym)keyval);
        app->x11_mods_pause    = gdk_mods_to_x11_mask(mods);
        if (app->x11_keycode_pause != 0) {
            for (int i = 0; i < 4; i++) {
                XGrabKey(
                    xdpy,
                    app->x11_keycode_pause,
                    app->x11_mods_pause | lock_variants[i],
                    xroot,
                    True,
                    GrabModeAsync,
                    GrabModeAsync
                );
            }
        }
    }

    XSync(xdpy, False);
    XSetErrorHandler(old_handler);
}

static GdkFilterReturn x11_root_event_filter(GdkXEvent *xevent, GdkEvent *event, gpointer data) {
    (void)event;
    ScreenRecApp *app = (ScreenRecApp *)data;
    XEvent *xe = (XEvent *)xevent;
    if (xe->type == KeyPress) {
        unsigned int clean_state = xe->xkey.state & ~(LockMask | Mod2Mask);
        if (app->x11_keycode_record != 0 &&
            (int)xe->xkey.keycode == app->x11_keycode_record &&
            clean_state == app->x11_mods_record) {
            start_or_stop_recording(app);
            return GDK_FILTER_REMOVE;
        }
        if (app->x11_keycode_pause != 0 &&
            (int)xe->xkey.keycode == app->x11_keycode_pause &&
            clean_state == app->x11_mods_pause) {
            pause_or_resume_recording(app);
            return GDK_FILTER_REMOVE;
        }
    }
    return GDK_FILTER_CONTINUE;
}
#endif

static bool copy_file_bytes(const char *src, const char *dst) {
    int in_fd = open(src, O_RDONLY);
    if (in_fd < 0) return false;
    int out_fd = open(dst, O_WRONLY | O_CREAT | O_TRUNC, 0644);
    if (out_fd < 0) {
        close(in_fd);
        return false;
    }
    char buf[65536];
    ssize_t n;
    bool ok = true;
    while ((n = read(in_fd, buf, sizeof(buf))) > 0) {
        ssize_t written = 0;
        while (written < n) {
            ssize_t w = write(out_fd, buf + written, (size_t)(n - written));
            if (w <= 0) {
                ok = false;
                break;
            }
            written += w;
        }
        if (!ok) break;
    }
    close(in_fd);
    close(out_fd);
    return ok;
}

static void prompt_save_mp4_dialog(ScreenRecApp *app) {
    struct stat st;
    if (stat(app->temp_mp4_path, &st) != 0 || st.st_size < 64) {
        app->has_unsaved_recording    = false;
        app->unsaved_mp4_bytes        = 0;
        app->unsaved_duration_seconds = 0;
        gtk_widget_hide(app->saved_box);
        gtk_label_set_text(
            GTK_LABEL(app->status_label),
            "Recording ended before MP4 video frames could be written."
        );
        unlink(app->temp_mp4_path);
        app->temp_mp4_path[0] = '\0';
        update_ui_state(app);
        return;
    }

    app->unsaved_mp4_bytes        = (uint64_t)st.st_size;
    app->unsaved_duration_seconds = app->elapsed_seconds > 0 ? app->elapsed_seconds : 1;

    char size_buf[32];
    char dur_buf[32];
    sr_format_bytes(app->unsaved_mp4_bytes, size_buf, sizeof(size_buf));
    sr_format_duration(app->unsaved_duration_seconds, dur_buf, sizeof(dur_buf));

    char default_name[128];
    sr_make_default_mp4_filename(app->source, default_name, sizeof(default_name));

    const char *videos_dir = g_get_user_special_dir(G_USER_DIRECTORY_VIDEOS);
    char fallback_videos[512];
    if (!videos_dir || !videos_dir[0]) {
        snprintf(fallback_videos, sizeof(fallback_videos), "%s/Videos", g_get_home_dir());
        g_mkdir_with_parents(fallback_videos, 0755);
        videos_dir = fallback_videos;
    }

    GtkFileChooserNative *native = gtk_file_chooser_native_new(
        "Save MP4 Screen Recording",
        GTK_WINDOW(app->window),
        GTK_FILE_CHOOSER_ACTION_SAVE,
        "_Save MP4",
        "_Cancel"
    );
    GtkFileChooser *chooser = GTK_FILE_CHOOSER(native);
    gtk_file_chooser_set_do_overwrite_confirmation(chooser, TRUE);
    gtk_file_chooser_set_current_folder(chooser, videos_dir);
    gtk_file_chooser_set_current_name(chooser, default_name);

    GtkFileFilter *mp4_filter = gtk_file_filter_new();
    gtk_file_filter_set_name(mp4_filter, "MP4 Video (*.mp4)");
    gtk_file_filter_add_pattern(mp4_filter, "*.mp4");
    gtk_file_chooser_add_filter(chooser, mp4_filter);

    gint res = gtk_native_dialog_run(GTK_NATIVE_DIALOG(native));
    if (res == GTK_RESPONSE_ACCEPT) {
        char *chosen = gtk_file_chooser_get_filename(chooser);
        if (chosen) {
            char final_path[512];
            if (g_str_has_suffix(chosen, ".mp4") || g_str_has_suffix(chosen, ".MP4")) {
                snprintf(final_path, sizeof(final_path), "%s", chosen);
            } else {
                snprintf(final_path, sizeof(final_path), "%s.mp4", chosen);
            }
            g_free(chosen);

            if (rename(app->temp_mp4_path, final_path) != 0) {
                if (copy_file_bytes(app->temp_mp4_path, final_path)) {
                    unlink(app->temp_mp4_path);
                }
            }

            app->temp_mp4_path[0]    = '\0';
            app->has_unsaved_recording = false;
            snprintf(app->last_saved_mp4_path, sizeof(app->last_saved_mp4_path), "%s", final_path);

            gchar *base = g_path_get_basename(final_path);
            char msg[640];
            snprintf(msg, sizeof(msg), "Saved: %s (%s · %s)", base ? base : final_path, size_buf, dur_buf);
            g_free(base);

            gtk_label_set_text(GTK_LABEL(app->saved_path_label), msg);
            gtk_widget_hide(app->btn_save_again);
            gtk_widget_hide(app->btn_discard_temp);
            gtk_widget_show(app->btn_play_saved);
            gtk_widget_show(app->btn_open_folder);
            gtk_widget_show(app->saved_path_label);
            gtk_widget_show(app->saved_box);
            gtk_label_set_text(GTK_LABEL(app->status_label), "MP4 saved — play video or open folder below.");
        }
    } else {
        app->has_unsaved_recording = true;
        char msg[160];
        snprintf(msg, sizeof(msg), "Unsaved MP4 ready (%s · %s)", size_buf, dur_buf);
        gtk_label_set_text(GTK_LABEL(app->saved_path_label), msg);
        gtk_widget_hide(app->btn_play_saved);
        gtk_widget_hide(app->btn_open_folder);
        gtk_widget_show(app->btn_save_again);
        gtk_widget_show(app->btn_discard_temp);
        gtk_widget_show(app->saved_path_label);
        gtk_widget_show(app->saved_box);
        gtk_label_set_text(
            GTK_LABEL(app->status_label),
            "Save canceled — your MP4 is kept safely. Click 'Save MP4 As...' or 'Discard'."
        );
    }

    g_object_unref(native);
    update_ui_state(app);
}

typedef struct {
    GtkWidget   *win;
    GtkWidget   *drawing;
    GMainLoop   *loop;
    GdkPixbuf   *snapshot;
    int          mon_x;
    int          mon_y;
    int          mon_w;
    int          mon_h;
    int          scale;
    bool         dragging;
    bool         finished;
    bool         canceled;
    int          start_x;
    int          start_y;
    int          cur_x;
    int          cur_y;
    char         hint_msg[128];
    SrRegionRect result;
} RegionOverlayCtx;

static gboolean region_overlay_draw(GtkWidget *widget, cairo_t *cr, gpointer user_data) {
    RegionOverlayCtx *ctx = (RegionOverlayCtx *)user_data;
    int alloc_w = gtk_widget_get_allocated_width(widget);
    int alloc_h = gtk_widget_get_allocated_height(widget);

    if (ctx->snapshot) {
        gdk_cairo_set_source_pixbuf(cr, ctx->snapshot, 0, 0);
        cairo_paint(cr);
    } else {
        cairo_set_operator(cr, CAIRO_OPERATOR_SOURCE);
        cairo_set_source_rgba(cr, 0.0, 0.0, 0.0, 0.0);
        cairo_paint(cr);
        cairo_set_operator(cr, CAIRO_OPERATOR_OVER);
    }

    /* Translucent dark backdrop */
    cairo_set_source_rgba(cr, 0.05, 0.09, 0.16, 0.45);
    cairo_rectangle(cr, 0, 0, alloc_w, alloc_h);
    cairo_fill(cr);

    if (ctx->dragging) {
        int left   = ctx->start_x < ctx->cur_x ? ctx->start_x : ctx->cur_x;
        int right  = ctx->start_x > ctx->cur_x ? ctx->start_x : ctx->cur_x;
        int top    = ctx->start_y < ctx->cur_y ? ctx->start_y : ctx->cur_y;
        int bottom = ctx->start_y > ctx->cur_y ? ctx->start_y : ctx->cur_y;
        if (left < 0) left = 0;
        if (top < 0) top = 0;
        if (right > alloc_w) right = alloc_w;
        if (bottom > alloc_h) bottom = alloc_h;

        int rw = right - left;
        int rh = bottom - top;

        if (rw > 0 && rh > 0) {
            cairo_save(cr);
            cairo_rectangle(cr, left, top, rw, rh);
            cairo_clip(cr);
            if (ctx->snapshot) {
                gdk_cairo_set_source_pixbuf(cr, ctx->snapshot, 0, 0);
                cairo_paint(cr);
            } else {
                cairo_set_operator(cr, CAIRO_OPERATOR_CLEAR);
                cairo_paint(cr);
                cairo_set_operator(cr, CAIRO_OPERATOR_OVER);
                cairo_set_source_rgba(cr, 1.0, 1.0, 1.0, 0.05);
                cairo_rectangle(cr, left, top, rw, rh);
                cairo_fill(cr);
            }
            cairo_restore(cr);

            SrRegionRect preview = sr_normalize_region_rect(
                ctx->start_x * ctx->scale,
                ctx->start_y * ctx->scale,
                ctx->cur_x * ctx->scale,
                ctx->cur_y * ctx->scale,
                ctx->mon_w * ctx->scale,
                ctx->mon_h * ctx->scale
            );

            cairo_set_line_width(cr, 2.0);
            if (preview.valid) {
                cairo_set_source_rgba(cr, 0.94, 0.27, 0.27, 0.95);
            } else {
                cairo_set_source_rgba(cr, 0.96, 0.62, 0.04, 0.95);
            }
            cairo_rectangle(cr, left + 1.0, top + 1.0, rw > 2 ? rw - 2.0 : 1.0, rh > 2 ? rh - 2.0 : 1.0);
            cairo_stroke(cr);

            char hud[96];
            if (preview.valid) {
                snprintf(hud, sizeof(hud), "%dx%d (%d, %d)", preview.width, preview.height, preview.x, preview.y);
            } else {
                snprintf(hud, sizeof(hud), "%dx%d (min 16x16)", rw * ctx->scale, rh * ctx->scale);
            }
            cairo_select_font_face(cr, "monospace", CAIRO_FONT_SLANT_NORMAL, CAIRO_FONT_WEIGHT_BOLD);
            cairo_set_font_size(cr, 13.0);
            cairo_text_extents_t ext;
            cairo_text_extents(cr, hud, &ext);
            double bx = left;
            double by = (top >= 32) ? (top - 28.0) : (bottom + 8.0);
            if (bx + ext.width + 16.0 > alloc_w) bx = alloc_w - ext.width - 16.0;
            if (bx < 4.0) bx = 4.0;
            cairo_set_source_rgba(cr, 0.06, 0.09, 0.16, 0.9);
            cairo_rectangle(cr, bx, by, ext.width + 14.0, 24.0);
            cairo_fill(cr);
            cairo_set_source_rgba(cr, 1.0, 1.0, 1.0, 1.0);
            cairo_move_to(cr, bx + 7.0, by + 16.5);
            cairo_show_text(cr, hud);
        }
    }

    /* Top instruction banner */
    const char *msg = ctx->hint_msg[0]
                          ? ctx->hint_msg
                          : "Drag to frame recording area  ·  Release to confirm  ·  Esc or Right-Click to cancel";
    cairo_select_font_face(cr, "sans-serif", CAIRO_FONT_SLANT_NORMAL, CAIRO_FONT_WEIGHT_BOLD);
    cairo_set_font_size(cr, 13.0);
    cairo_text_extents_t mext;
    cairo_text_extents(cr, msg, &mext);
    double px = (alloc_w - (mext.width + 24.0)) / 2.0;
    if (px < 8.0) px = 8.0;
    cairo_set_source_rgba(cr, 0.06, 0.09, 0.16, 0.88);
    cairo_rectangle(cr, px, 16.0, mext.width + 24.0, 30.0);
    cairo_fill(cr);
    cairo_set_source_rgba(cr, 0.97, 0.98, 0.99, 1.0);
    cairo_move_to(cr, px + 12.0, 35.5);
    cairo_show_text(cr, msg);

    return TRUE;
}

static gboolean region_overlay_on_button_press(GtkWidget *w, GdkEventButton *ev, gpointer user_data) {
    (void)w;
    RegionOverlayCtx *ctx = (RegionOverlayCtx *)user_data;
    if (ev->button == 3) {
        ctx->canceled = true;
        ctx->finished = true;
        if (ctx->loop && g_main_loop_is_running(ctx->loop)) g_main_loop_quit(ctx->loop);
        return TRUE;
    }
    if (ev->button == 1) {
        ctx->dragging    = true;
        ctx->start_x     = (int)ev->x;
        ctx->start_y     = (int)ev->y;
        ctx->cur_x       = (int)ev->x;
        ctx->cur_y       = (int)ev->y;
        ctx->hint_msg[0] = '\0';
        gtk_widget_queue_draw(ctx->drawing);
        return TRUE;
    }
    return FALSE;
}

static gboolean region_overlay_on_motion(GtkWidget *w, GdkEventMotion *ev, gpointer user_data) {
    (void)w;
    RegionOverlayCtx *ctx = (RegionOverlayCtx *)user_data;
    if (!ctx->dragging) return FALSE;
    ctx->cur_x = (int)ev->x;
    ctx->cur_y = (int)ev->y;
    gtk_widget_queue_draw(ctx->drawing);
    return TRUE;
}

static gboolean region_overlay_on_button_release(GtkWidget *w, GdkEventButton *ev, gpointer user_data) {
    (void)w;
    RegionOverlayCtx *ctx = (RegionOverlayCtx *)user_data;
    if (ev->button != 1 || !ctx->dragging) return FALSE;

    ctx->cur_x    = (int)ev->x;
    ctx->cur_y    = (int)ev->y;
    ctx->dragging = false;

    SrRegionRect norm = sr_normalize_region_rect(
        ctx->start_x * ctx->scale,
        ctx->start_y * ctx->scale,
        ctx->cur_x * ctx->scale,
        ctx->cur_y * ctx->scale,
        ctx->mon_w * ctx->scale,
        ctx->mon_h * ctx->scale
    );
    if (norm.valid) {
        ctx->result   = norm;
        ctx->finished = true;
        ctx->canceled = false;
        if (ctx->loop && g_main_loop_is_running(ctx->loop)) g_main_loop_quit(ctx->loop);
    } else {
        snprintf(ctx->hint_msg, sizeof(ctx->hint_msg), "Area too small (min 16x16) — drag again or press Esc to cancel");
        gtk_widget_queue_draw(ctx->drawing);
    }
    return TRUE;
}

static gboolean region_overlay_on_key_press(GtkWidget *w, GdkEventKey *ev, gpointer user_data) {
    (void)w;
    RegionOverlayCtx *ctx = (RegionOverlayCtx *)user_data;
    if (ev->keyval == GDK_KEY_Escape) {
        ctx->canceled = true;
        ctx->finished = true;
        if (ctx->loop && g_main_loop_is_running(ctx->loop)) g_main_loop_quit(ctx->loop);
        return TRUE;
    }
    return FALSE;
}

static void region_overlay_on_realize(GtkWidget *w, gpointer user_data) {
    (void)user_data;
    GdkWindow *gw = gtk_widget_get_window(w);
    if (gw) {
        GdkCursor *cur = gdk_cursor_new_for_display(gtk_widget_get_display(w), GDK_CROSSHAIR);
        if (cur) {
            gdk_window_set_cursor(gw, cur);
            g_object_unref(cur);
        }
    }
}

static void region_overlay_init_window(RegionOverlayCtx *ctx, bool use_snapshot) {
    memset(ctx, 0, sizeof(*ctx));
    get_primary_screen_geometry_ex(&ctx->mon_x, &ctx->mon_y, &ctx->mon_w, &ctx->mon_h, &ctx->scale);

    GdkScreen *screen = gdk_screen_get_default();
    bool composited = screen && gdk_screen_is_composited(screen);
    if (use_snapshot && !composited) {
        GdkWindow *root = gdk_get_default_root_window();
        if (root) {
            ctx->snapshot = gdk_pixbuf_get_from_window(root, ctx->mon_x, ctx->mon_y, ctx->mon_w, ctx->mon_h);
        }
    }

    ctx->win = gtk_window_new(GTK_WINDOW_TOPLEVEL);
    gtk_window_set_title(GTK_WINDOW(ctx->win), "ScreenRec Area Selector");
    gtk_window_set_decorated(GTK_WINDOW(ctx->win), FALSE);
    gtk_window_set_skip_taskbar_hint(GTK_WINDOW(ctx->win), TRUE);
    gtk_window_set_skip_pager_hint(GTK_WINDOW(ctx->win), TRUE);
    gtk_window_set_keep_above(GTK_WINDOW(ctx->win), TRUE);
    gtk_window_set_default_size(GTK_WINDOW(ctx->win), ctx->mon_w, ctx->mon_h);
    gtk_window_move(GTK_WINDOW(ctx->win), ctx->mon_x, ctx->mon_y);
    gtk_widget_set_app_paintable(ctx->win, TRUE);

    if (composited && screen) {
        GdkVisual *rgba = gdk_screen_get_rgba_visual(screen);
        if (rgba) gtk_widget_set_visual(ctx->win, rgba);
    }

    ctx->drawing = gtk_drawing_area_new();
    gtk_widget_add_events(
        ctx->drawing,
        GDK_BUTTON_PRESS_MASK | GDK_BUTTON_RELEASE_MASK | GDK_POINTER_MOTION_MASK
    );
    gtk_widget_set_size_request(ctx->drawing, ctx->mon_w, ctx->mon_h);
    gtk_container_add(GTK_CONTAINER(ctx->win), ctx->drawing);

    g_signal_connect(ctx->win, "realize", G_CALLBACK(region_overlay_on_realize), ctx);
    g_signal_connect(ctx->win, "key-press-event", G_CALLBACK(region_overlay_on_key_press), ctx);
    g_signal_connect(ctx->drawing, "draw", G_CALLBACK(region_overlay_draw), ctx);
    g_signal_connect(ctx->drawing, "button-press-event", G_CALLBACK(region_overlay_on_button_press), ctx);
    g_signal_connect(ctx->drawing, "motion-notify-event", G_CALLBACK(region_overlay_on_motion), ctx);
    g_signal_connect(ctx->drawing, "button-release-event", G_CALLBACK(region_overlay_on_button_release), ctx);
}

static void region_overlay_cleanup(RegionOverlayCtx *ctx) {
    if (ctx->win) {
        gtk_widget_destroy(ctx->win);
        ctx->win = NULL;
    }
    if (ctx->snapshot) {
        g_object_unref(ctx->snapshot);
        ctx->snapshot = NULL;
    }
    if (ctx->loop) {
        g_main_loop_unref(ctx->loop);
        ctx->loop = NULL;
    }
}

static bool open_region_selection_overlay(ScreenRecApp *app, SrRegionRect *out_rect) {
    if (!out_rect) return false;
    gtk_widget_hide(app->window);
    while (gtk_events_pending()) gtk_main_iteration_do(FALSE);
    g_usleep(120000);

    RegionOverlayCtx ctx;
    region_overlay_init_window(&ctx, true);
    ctx.loop = g_main_loop_new(NULL, FALSE);

    gtk_widget_show_all(ctx.win);
    gtk_window_fullscreen(GTK_WINDOW(ctx.win));
    gtk_window_present(GTK_WINDOW(ctx.win));

    if (!ctx.finished) {
        g_main_loop_run(ctx.loop);
    }

    bool accepted = (!ctx.canceled && ctx.result.valid);
    if (accepted) {
        *out_rect = ctx.result;
    }
    region_overlay_cleanup(&ctx);

    gtk_widget_show_all(app->window);
    if (app->saved_box && !app->last_saved_mp4_path[0] && !app->has_unsaved_recording) {
        gtk_widget_hide(app->saved_box);
    }
    update_ui_state(app);
    return accepted;
}

static void cancel_finalize_watchdog(ScreenRecApp *app) {
    if (!app) return;
    remove_source_safe(&app->finalize_watchdog_id);
    remove_source_safe(&app->finalize_nudge_id);
    app->finalize_ticks = 0;
}

static gboolean on_gst_exited_nudge_ffmpeg(gpointer user_data) {
    ScreenRecApp *app = (ScreenRecApp *)user_data;
    app->finalize_nudge_id = 0;
    if (app->state == APP_STATE_FINALIZING && app->ffmpeg_pid > 0) {
        kill(app->ffmpeg_pid, SIGINT);
    }
    return G_SOURCE_REMOVE;
}

static gboolean on_finalize_watchdog_tick(gpointer user_data) {
    ScreenRecApp *app = (ScreenRecApp *)user_data;
    if (app->state != APP_STATE_FINALIZING) {
        app->finalize_watchdog_id = 0;
        return G_SOURCE_REMOVE;
    }

    app->finalize_ticks++;

    if (app->finalize_ticks == 1) {
        sr_wayland_portal_close_screencast(&app->active_portal);
        if (app->gst_pid > 0) {
            kill(app->gst_pid, SIGTERM);
        }
        if (app->ffmpeg_pid > 0) {
            kill(app->ffmpeg_pid, SIGINT);
        }
        return G_SOURCE_CONTINUE;
    }

    if (app->finalize_ticks == 3) {
        if (app->gst_pid > 0) {
            kill(app->gst_pid, SIGKILL);
        }
        if (app->ffmpeg_pid > 0) {
            kill(app->ffmpeg_pid, SIGTERM);
        }
        return G_SOURCE_CONTINUE;
    }

    if (app->finalize_ticks >= 5) {
        app->finalize_watchdog_id = 0;
        remove_source_safe(&app->finalize_nudge_id);
        remove_source_safe(&app->timer_source_id);
        remove_source_safe(&app->gst_watch_id);
        remove_source_safe(&app->ff_watch_id);
        remove_source_safe(&app->gst_stderr_watch_id);
        remove_source_safe(&app->ff_stderr_watch_id);

        if (app->gst_pid > 0) {
            kill(app->gst_pid, SIGKILL);
            int st = 0;
            waitpid(app->gst_pid, &st, WNOHANG);
            g_spawn_close_pid(app->gst_pid);
            app->gst_pid = 0;
        }
        if (app->ffmpeg_pid > 0) {
            kill(app->ffmpeg_pid, SIGKILL);
            int st = 0;
            waitpid(app->ffmpeg_pid, &st, WNOHANG);
            g_spawn_close_pid(app->ffmpeg_pid);
            app->ffmpeg_pid = 0;
        }

        close_fd_safe(&app->ffmpeg_stdin_fd);
        drain_fd_last_line(&app->ff_stderr_fd, app->last_capture_error, sizeof(app->last_capture_error));
        drain_fd_last_line(&app->gst_stderr_fd, app->last_capture_error, sizeof(app->last_capture_error));
        stop_audio_keepalive(app);
        sr_wayland_portal_close_screencast(&app->active_portal);

        app->state          = APP_STATE_IDLE;
        app->finalize_ticks = 0;
        update_ui_state(app);

        struct stat st;
        if (app->temp_mp4_path[0] && stat(app->temp_mp4_path, &st) == 0 && st.st_size >= 64) {
            prompt_save_mp4_dialog(app);
        } else {
            gtk_label_set_text(
                GTK_LABEL(app->status_label),
                "Finalizing timed out; capture process was terminated."
            );
        }
        return G_SOURCE_REMOVE;
    }

    return G_SOURCE_CONTINUE;
}

static void on_gst_child_exited(GPid pid, gint status, gpointer user_data) {
    (void)status;
    ScreenRecApp *app = (ScreenRecApp *)user_data;
    g_spawn_close_pid(pid);
    if (app->gst_pid == pid) {
        app->gst_pid = 0;
    }
    app->gst_watch_id = 0;
    remove_source_safe(&app->gst_stderr_watch_id);
    drain_fd_last_line(&app->gst_stderr_fd, app->last_capture_error, sizeof(app->last_capture_error));

    if (app->state == APP_STATE_FINALIZING && app->ffmpeg_pid > 0 && app->finalize_nudge_id == 0) {
        app->finalize_nudge_id = g_timeout_add(450, on_gst_exited_nudge_ffmpeg, app);
    }
}

static void on_ffmpeg_child_exited(GPid pid, gint status, gpointer user_data) {
    (void)status;
    ScreenRecApp *app = (ScreenRecApp *)user_data;
    cancel_finalize_watchdog(app);
    g_spawn_close_pid(pid);

    remove_source_safe(&app->timer_source_id);
    close_fd_safe(&app->ffmpeg_stdin_fd);
    app->ffmpeg_pid = 0;
    app->ff_watch_id = 0;

    remove_source_safe(&app->ff_stderr_watch_id);
    remove_source_safe(&app->gst_stderr_watch_id);

    char ff_err[512] = {0};
    char gst_err[512] = {0};
    drain_fd_last_line(&app->ff_stderr_fd, ff_err, sizeof(ff_err));
    drain_fd_last_line(&app->gst_stderr_fd, gst_err, sizeof(gst_err));
    if (ff_err[0]) {
        snprintf(app->last_capture_error, sizeof(app->last_capture_error), "%s", ff_err);
    } else if (gst_err[0]) {
        snprintf(app->last_capture_error, sizeof(app->last_capture_error), "%s", gst_err);
    }

    if (app->gst_pid > 0) {
        kill(app->gst_pid, SIGTERM);
    }
    stop_audio_keepalive(app);
    sr_wayland_portal_close_screencast(&app->active_portal);

    bool was_stopping = (app->state == APP_STATE_FINALIZING);
    app->state = APP_STATE_IDLE;
    update_ui_state(app);

    if (was_stopping) {
        prompt_save_mp4_dialog(app);
    } else {
        struct stat st;
        if (stat(app->temp_mp4_path, &st) == 0 && st.st_size >= 64) {
            prompt_save_mp4_dialog(app);
        } else if (app->last_capture_error[0]) {
            char msg[600];
            snprintf(msg, sizeof(msg), "Capture stopped: %s", app->last_capture_error);
            gtk_label_set_text(GTK_LABEL(app->status_label), msg);
        } else {
            gtk_label_set_text(
                GTK_LABEL(app->status_label),
                "Capture process stopped unexpectedly. Check FFmpeg / audio device availability."
            );
        }
    }
}

static gboolean on_recording_tick(gpointer user_data) {
    ScreenRecApp *app = (ScreenRecApp *)user_data;
    if (app->state == APP_STATE_RECORDING) {
        app->elapsed_seconds++;
        char tbuf[32];
        sr_format_duration(app->elapsed_seconds, tbuf, sizeof(tbuf));
        gtk_label_set_text(GTK_LABEL(app->timer_label), tbuf);
    }
    return G_SOURCE_CONTINUE;
}

static void child_leave_fds_open(gpointer user_data) {
    (void)user_data;
    /* Allows inherited PipeWire fd to stay open across fork/exec for gst-launch-1.0 */
}

static void refresh_audio_and_combo(ScreenRecApp *app) {
    char prev_mic[192] = {0};
    int prev_idx = gtk_combo_box_get_active(GTK_COMBO_BOX(app->mic_combo));
    if (prev_idx >= 0 && prev_idx < app->audio_info.mic_count) {
        snprintf(prev_mic, sizeof(prev_mic), "%s", app->audio_info.mic_sources[prev_idx]);
    }

    sr_probe_audio_devices(&app->audio_info);

    gtk_combo_box_text_remove_all(GTK_COMBO_BOX_TEXT(app->mic_combo));
    int restore_idx = 0;
    for (int i = 0; i < app->audio_info.mic_count; i++) {
        gtk_combo_box_text_append_text(GTK_COMBO_BOX_TEXT(app->mic_combo), app->audio_info.mic_labels[i]);
        if (prev_mic[0] && strcmp(prev_mic, app->audio_info.mic_sources[i]) == 0) {
            restore_idx = i;
        }
    }
    gtk_combo_box_set_active(GTK_COMBO_BOX(app->mic_combo), restore_idx);
}

static bool start_wayland_recording(ScreenRecApp *app, const SrCaptureConfig *cfg) {
    char gst_ready_err[256] = {0};
    if (!sr_check_wayland_gstreamer_ready(gst_ready_err, sizeof(gst_ready_err))) {
        gtk_label_set_text(GTK_LABEL(app->status_label), gst_ready_err);
        return false;
    }

    gtk_label_set_text(
        GTK_LABEL(app->status_label),
        app->source == SR_SOURCE_REGION
            ? "Select the screen to crop in the system Wayland dialog..."
            : "Select the screen or window in the system Wayland dialog..."
    );
    while (gtk_events_pending()) gtk_main_iteration();

    sr_wayland_portal_close_screencast(&app->active_portal);
    if (!sr_wayland_portal_open_screencast(app->source, app->include_cursor, &app->active_portal)) {
        gtk_label_set_text(GTK_LABEL(app->status_label), app->active_portal.error_message);
        return false;
    }

    /* Clear FD_CLOEXEC on active_portal.pipewire_fd so gst-launch-1.0 inherits it */
    int flags = fcntl(app->active_portal.pipewire_fd, F_GETFD);
    if (flags >= 0) {
        fcntl(app->active_portal.pipewire_fd, F_SETFD, flags & ~FD_CLOEXEC);
    }

    char fd_arg[32], path_arg[32];
    snprintf(fd_arg, sizeof(fd_arg), "fd=%d", app->active_portal.pipewire_fd);
    snprintf(path_arg, sizeof(path_arg), "path=%u", app->active_portal.node_id);

    char *gst_argv[] = {
        "gst-launch-1.0",
        "-q",
        "-e",
        "pipewiresrc",
        fd_arg,
        path_arg,
        "do-timestamp=true",
        "always-copy=true",
        "!",
        "videorate",
        "!",
        "video/x-raw,framerate=30/1",
        "!",
        "videoconvert",
        "!",
        "video/x-raw,format=I420",
        "!",
        "queue",
        "!",
        "matroskamux",
        "streamable=true",
        "!",
        "fdsink",
        "fd=1",
        NULL
    };

    gint gst_stdout_fd = -1;
    gint gst_stderr_fd = -1;
    GError *err = NULL;
    gboolean gst_ok = g_spawn_async_with_pipes(
        NULL,
        gst_argv,
        NULL,
        G_SPAWN_SEARCH_PATH | G_SPAWN_LEAVE_DESCRIPTORS_OPEN | G_SPAWN_DO_NOT_REAP_CHILD,
        child_leave_fds_open,
        NULL,
        &app->gst_pid,
        NULL,
        &gst_stdout_fd,
        &gst_stderr_fd,
        &err
    );
    close_fd_safe(&app->active_portal.pipewire_fd);

    if (!gst_ok) {
        close_fd_safe(&gst_stdout_fd);
        close_fd_safe(&gst_stderr_fd);
        sr_wayland_portal_close_screencast(&app->active_portal);
        char msg[320];
        snprintf(
            msg,
            sizeof(msg),
            "Failed to launch PipeWire GStreamer bridge (gst-launch-1.0): %s",
            err ? err->message : "missing gstreamer1.0-pipewire"
        );
        gtk_label_set_text(GTK_LABEL(app->status_label), msg);
        if (err) g_error_free(err);
        return false;
    }

    app->gst_stderr_fd = gst_stderr_fd;
    app->gst_watch_id  = g_child_watch_add(app->gst_pid, on_gst_child_exited, app);
    attach_stderr_watch(app, app->gst_stderr_fd, &app->gst_stderr_watch_id);

    if (cfg->system_audio) {
        start_audio_keepalive(app, cfg->sink_monitor);
    }

    int ff_err_pipe[2] = { -1, -1 };
    if (pipe(ff_err_pipe) == 0) {
        int rflags = fcntl(ff_err_pipe[0], F_GETFD);
        if (rflags >= 0) fcntl(ff_err_pipe[0], F_SETFD, rflags | FD_CLOEXEC);
    }

    char **ff_argv = sr_build_wayland_ffmpeg_argv(cfg);
    gboolean ff_ok = g_spawn_async_with_fds(
        NULL,
        ff_argv,
        NULL,
        G_SPAWN_SEARCH_PATH | G_SPAWN_DO_NOT_REAP_CHILD,
        NULL,
        NULL,
        &app->ffmpeg_pid,
        gst_stdout_fd,
        -1,
        ff_err_pipe[1],
        &err
    );
    sr_free_argv(ff_argv);
    close_fd_safe(&gst_stdout_fd);
    close_fd_safe(&ff_err_pipe[1]);

    if (!ff_ok) {
        close_fd_safe(&ff_err_pipe[0]);
        if (app->gst_pid > 0) {
            kill(app->gst_pid, SIGTERM);
        }
        stop_audio_keepalive(app);
        sr_wayland_portal_close_screencast(&app->active_portal);
        char msg[320];
        snprintf(msg, sizeof(msg), "Failed to launch FFmpeg MP4 encoder: %s", err ? err->message : "error");
        gtk_label_set_text(GTK_LABEL(app->status_label), msg);
        if (err) g_error_free(err);
        return false;
    }

    app->ff_stderr_fd    = ff_err_pipe[0];
    app->ffmpeg_stdin_fd = -1;
    app->ff_watch_id     = g_child_watch_add(app->ffmpeg_pid, on_ffmpeg_child_exited, app);
    attach_stderr_watch(app, app->ff_stderr_fd, &app->ff_stderr_watch_id);
    return true;
}

static bool start_x11_recording(ScreenRecApp *app, SrCaptureConfig *cfg) {
    if (app->source == SR_SOURCE_SCREEN) {
        cfg->capture_x = 0;
        cfg->capture_y = 0;
        get_primary_screen_geometry(&cfg->capture_width, &cfg->capture_height);
    } else if (app->source == SR_SOURCE_REGION) {
        cfg->capture_x      = app->selected_region.x;
        cfg->capture_y      = app->selected_region.y;
        cfg->capture_width  = app->selected_region.width;
        cfg->capture_height = app->selected_region.height;
    } else {
        int sel = gtk_combo_box_get_active(GTK_COMBO_BOX(app->window_combo));
        if (sel >= 0 && sel < app->filtered_count) {
            const SrWindowEntry *w = &app->windows[app->filtered_indices[sel]];
            cfg->capture_x      = w->x;
            cfg->capture_y      = w->y;
            cfg->capture_width  = w->width;
            cfg->capture_height = w->height;
        } else {
            gtk_label_set_text(
                GTK_LABEL(app->status_label),
                "Click on the target window on your screen to start recording..."
            );
            while (gtk_events_pending()) gtk_main_iteration();
            if (!pick_window_via_xwininfo(
                    &cfg->capture_x,
                    &cfg->capture_y,
                    &cfg->capture_width,
                    &cfg->capture_height
                )) {
                gtk_label_set_text(GTK_LABEL(app->status_label), "Window selection canceled.");
                return false;
            }
        }
    }

    if (cfg->system_audio) {
        start_audio_keepalive(app, cfg->sink_monitor);
    }

    char **ff_argv = sr_build_x11_ffmpeg_argv(cfg);
    GError *err = NULL;
    gint stdin_fd = -1;
    gint stderr_fd = -1;
    gboolean ok = g_spawn_async_with_pipes(
        NULL,
        ff_argv,
        NULL,
        G_SPAWN_SEARCH_PATH | G_SPAWN_DO_NOT_REAP_CHILD,
        NULL,
        NULL,
        &app->ffmpeg_pid,
        &stdin_fd,
        NULL,
        &stderr_fd,
        &err
    );
    sr_free_argv(ff_argv);

    if (!ok) {
        close_fd_safe(&stdin_fd);
        close_fd_safe(&stderr_fd);
        stop_audio_keepalive(app);
        char msg[320];
        snprintf(msg, sizeof(msg), "Failed to launch FFmpeg: %s", err ? err->message : "error");
        gtk_label_set_text(GTK_LABEL(app->status_label), msg);
        if (err) g_error_free(err);
        return false;
    }

    app->ffmpeg_stdin_fd = stdin_fd;
    app->ff_stderr_fd    = stderr_fd;
    app->ff_watch_id     = g_child_watch_add(app->ffmpeg_pid, on_ffmpeg_child_exited, app);
    attach_stderr_watch(app, app->ff_stderr_fd, &app->ff_stderr_watch_id);
    return true;
}

static void cancel_countdown(ScreenRecApp *app, bool show_canceled_status) {
    if (!app) return;
    remove_source_safe(&app->countdown_source_id);
    app->countdown_remaining = 0;
    if (app->state == APP_STATE_COUNTDOWN) {
        app->state = APP_STATE_IDLE;
        if (show_canceled_status && app->status_label) {
            gtk_label_set_text(GTK_LABEL(app->status_label), "Countdown canceled.");
        }
        update_ui_state(app);
    }
}

static bool launch_recording_pipeline(ScreenRecApp *app) {
    app->last_capture_error[0] = '\0';
    app->has_unsaved_recording = false;
    app->unsaved_mp4_bytes     = 0;
    app->last_saved_mp4_path[0] = '\0';
    remove_source_safe(&app->ff_stderr_watch_id);
    remove_source_safe(&app->gst_stderr_watch_id);
    close_fd_safe(&app->ff_stderr_fd);
    close_fd_safe(&app->gst_stderr_fd);

    /* Refresh audio devices right before capture starts */
    refresh_audio_and_combo(app);

    /* Start a new recording */
    snprintf(
        app->temp_mp4_path,
        sizeof(app->temp_mp4_path),
        "%s/screenrec-active-%u.mp4",
        g_get_tmp_dir(),
        (unsigned)getpid()
    );
    unlink(app->temp_mp4_path);

    int mic_idx = gtk_combo_box_get_active(GTK_COMBO_BOX(app->mic_combo));
    const char *chosen_mic = (mic_idx >= 0 && mic_idx < app->audio_info.mic_count)
                                 ? app->audio_info.mic_sources[mic_idx]
                                 : app->audio_info.default_mic_source;

    bool use_sys_audio = app->system_audio && app->audio_info.pulse_available && app->audio_info.has_sink_monitor;
    bool use_mic_audio = app->mic_audio && app->audio_info.pulse_available && app->audio_info.has_mic_source &&
                         chosen_mic && chosen_mic[0] != '\0';

    SrCaptureConfig cfg = {
        .source          = app->source,
        .system_audio    = use_sys_audio,
        .mic_audio       = use_mic_audio,
        .include_cursor  = app->include_cursor,
        .sink_monitor    = app->audio_info.default_sink_monitor,
        .mic_source      = chosen_mic,
        .x11_display     = app->display_info.x11_display[0] ? app->display_info.x11_display : ":0",
        .capture_x       = app->source == SR_SOURCE_REGION ? app->selected_region.x : 0,
        .capture_y       = app->source == SR_SOURCE_REGION ? app->selected_region.y : 0,
        .capture_width   = app->source == SR_SOURCE_REGION ? app->selected_region.width : 0,
        .capture_height  = app->source == SR_SOURCE_REGION ? app->selected_region.height : 0,
        .output_mp4_path = app->temp_mp4_path,
    };

    bool started = false;
    if (app->display_info.protocol == SR_PROTO_WAYLAND) {
        started = start_wayland_recording(app, &cfg);
    } else {
        started = start_x11_recording(app, &cfg);
    }

    if (started) {
        app->state           = APP_STATE_RECORDING;
        app->elapsed_seconds = 0;
        gtk_label_set_text(GTK_LABEL(app->timer_label), "00:00");
        gtk_widget_hide(app->saved_box);
        app->timer_source_id = g_timeout_add_seconds(1, on_recording_tick, app);

        bool wanted_missing_audio =
            (app->system_audio && !use_sys_audio) || (app->mic_audio && !use_mic_audio);
        if (wanted_missing_audio) {
            gtk_label_set_text(
                GTK_LABEL(app->status_label),
                "Recording video (unavailable audio device skipped) — press F9 to Stop & Save MP4."
            );
        } else {
            gtk_label_set_text(
                GTK_LABEL(app->status_label),
                "Recording in progress — press F9 to Stop & Save MP4, or F10 to Pause."
            );
        }
        update_ui_state(app);
        return true;
    }

    app->state = APP_STATE_IDLE;
    update_ui_state(app);
    return false;
}

static gboolean on_countdown_tick(gpointer user_data) {
    ScreenRecApp *app = (ScreenRecApp *)user_data;
    if (app->state != APP_STATE_COUNTDOWN) {
        app->countdown_source_id = 0;
        return G_SOURCE_REMOVE;
    }

    app->countdown_remaining--;
    if (app->countdown_remaining > 0) {
        update_ui_state(app);
        return G_SOURCE_CONTINUE;
    }

    app->countdown_source_id = 0;
    launch_recording_pipeline(app);
    return G_SOURCE_REMOVE;
}

static void start_or_stop_recording(ScreenRecApp *app) {
    if (app->state == APP_STATE_FINALIZING) return;

    if (app->state == APP_STATE_COUNTDOWN) {
        cancel_countdown(app, true);
        return;
    }

    if (app->state == APP_STATE_RECORDING || app->state == APP_STATE_PAUSED) {
        if (app->state == APP_STATE_PAUSED) {
            if (app->gst_pid > 0) kill(app->gst_pid, SIGCONT);
            if (app->ffmpeg_pid > 0) kill(app->ffmpeg_pid, SIGCONT);
        }

        app->state = APP_STATE_FINALIZING;
        update_ui_state(app);
        gtk_label_set_text(GTK_LABEL(app->status_label), "Finalizing H.264/AAC MP4 container...");

        cancel_finalize_watchdog(app);
        app->finalize_watchdog_id = g_timeout_add(800, on_finalize_watchdog_tick, app);

        if (app->gst_pid > 0) {
            /* -e (--eos-on-shutdown) causes gst-launch-1.0 to emit EOS and close pipe:0 cleanly */
            kill(app->gst_pid, SIGINT);
        } else if (app->ffmpeg_stdin_fd >= 0) {
            ssize_t _w = write(app->ffmpeg_stdin_fd, "q\n", 2);
            (void)_w;
            close_fd_safe(&app->ffmpeg_stdin_fd);
        } else if (app->ffmpeg_pid > 0) {
            kill(app->ffmpeg_pid, SIGINT);
        }
        return;
    }

    /* Ensure region is selected when in SR_SOURCE_REGION mode */
    if (app->source == SR_SOURCE_REGION && !app->selected_region.valid) {
        if (app->cli_test_region.valid) {
            app->selected_region = app->cli_test_region;
        } else if (!open_region_selection_overlay(app, &app->selected_region)) {
            gtk_label_set_text(GTK_LABEL(app->status_label), "Area selection canceled.");
            return;
        }
        update_ui_state(app);
    }

    if (app->countdown_seconds > 0) {
        remove_source_safe(&app->countdown_source_id);
        app->state               = APP_STATE_COUNTDOWN;
        app->countdown_remaining = app->countdown_seconds;
        gtk_widget_hide(app->saved_box);
        gtk_label_set_text(
            GTK_LABEL(app->status_label),
            "Countdown active — switch to your target window or click Cancel."
        );
        update_ui_state(app);
        app->countdown_source_id = g_timeout_add_seconds(1, on_countdown_tick, app);
        return;
    }

    launch_recording_pipeline(app);
}

static void pause_or_resume_recording(ScreenRecApp *app) {
    if (app->state == APP_STATE_RECORDING) {
        if (app->gst_pid > 0) kill(app->gst_pid, SIGSTOP);
        if (app->ffmpeg_pid > 0) kill(app->ffmpeg_pid, SIGSTOP);
        app->state = APP_STATE_PAUSED;
        gtk_label_set_text(GTK_LABEL(app->status_label), "Recording paused — press F10 to Resume.");
        update_ui_state(app);
    } else if (app->state == APP_STATE_PAUSED) {
        if (app->ffmpeg_pid > 0) kill(app->ffmpeg_pid, SIGCONT);
        if (app->gst_pid > 0) kill(app->gst_pid, SIGCONT);
        app->state = APP_STATE_RECORDING;
        gtk_label_set_text(GTK_LABEL(app->status_label), "Recording resumed.");
        update_ui_state(app);
    }
}

static void update_ui_state(ScreenRecApp *app) {
    bool idle       = (app->state == APP_STATE_IDLE);
    bool countdown  = (app->state == APP_STATE_COUNTDOWN);
    bool busy_final = (app->state == APP_STATE_FINALIZING);
    bool active_rec = (app->state == APP_STATE_RECORDING || app->state == APP_STATE_PAUSED);

    gtk_widget_set_sensitive(app->btn_src_screen, idle);
    gtk_widget_set_sensitive(app->btn_src_window, idle);
    gtk_widget_set_sensitive(app->btn_src_browser, idle);
    gtk_widget_set_sensitive(app->btn_src_region, idle);
    gtk_widget_set_sensitive(app->window_combo, idle);
    gtk_widget_set_sensitive(app->window_refresh_btn, idle);
    gtk_widget_set_sensitive(app->btn_pick_region, idle);
    gtk_widget_set_sensitive(app->btn_clear_region, idle && app->selected_region.valid);
    gtk_widget_set_sensitive(app->chk_sys_audio, idle);
    gtk_widget_set_sensitive(app->chk_mic_audio, idle);
    gtk_widget_set_sensitive(app->mic_combo, idle && app->mic_audio);
    gtk_widget_set_sensitive(app->chk_cursor, idle);
    gtk_widget_set_sensitive(app->chk_countdown, idle);

    gtk_widget_set_visible(app->mic_combo, app->mic_audio);

    if (app->source == SR_SOURCE_WINDOW || app->source == SR_SOURCE_BROWSER) {
        if (app->display_info.protocol == SR_PROTO_WAYLAND) {
            gtk_widget_hide(app->window_combo);
            gtk_widget_hide(app->window_refresh_btn);
            gtk_label_set_text(
                GTK_LABEL(app->window_hint_label),
                app->source == SR_SOURCE_BROWSER
                    ? "Your system Wayland dialog will let you choose the browser window on Start."
                    : "Your system Wayland dialog will let you choose the application window on Start."
            );
            gtk_widget_show(app->window_hint_label);
        } else {
            gtk_widget_hide(app->window_hint_label);
            gtk_widget_show(app->window_combo);
            gtk_widget_show(app->window_refresh_btn);
        }
        gtk_widget_show(app->window_picker_box);
        gtk_widget_hide(app->region_picker_box);
    } else if (app->source == SR_SOURCE_REGION) {
        gtk_widget_hide(app->window_picker_box);
        gtk_button_set_label(
            GTK_BUTTON(app->btn_pick_region),
            app->selected_region.valid ? "Redraw Area..." : "Draw Area..."
        );
        if (app->selected_region.valid) {
            char rbuf[96];
            snprintf(
                rbuf,
                sizeof(rbuf),
                "Selected Area: %dx%d at (%d, %d)",
                app->selected_region.width,
                app->selected_region.height,
                app->selected_region.x,
                app->selected_region.y
            );
            gtk_label_set_text(GTK_LABEL(app->region_summary_label), rbuf);
        } else {
            gtk_label_set_text(
                GTK_LABEL(app->region_summary_label),
                "No area drawn — click 'Draw Area...' or start to select"
            );
        }
        gtk_widget_show_all(app->region_picker_box);
    } else {
        gtk_widget_hide(app->window_picker_box);
        gtk_widget_hide(app->region_picker_box);
    }

    char k_rec[48], k_pause[48], k_sys[48], k_mic[48], k_cur[48];
    format_accel_human(app->shortcuts.toggle_record, k_rec, sizeof(k_rec));
    format_accel_human(app->shortcuts.toggle_pause, k_pause, sizeof(k_pause));
    format_accel_human(app->shortcuts.toggle_sys_audio, k_sys, sizeof(k_sys));
    format_accel_human(app->shortcuts.toggle_mic, k_mic, sizeof(k_mic));
    format_accel_human(app->shortcuts.toggle_cursor, k_cur, sizeof(k_cur));

    char step_buf[160];
    if (countdown) {
        snprintf(
            step_buf,
            sizeof(step_buf),
            "Step 2 of 3: Starting in %ds... (press %s or Cancel to abort)",
            app->countdown_remaining,
            k_rec
        );
    } else if (app->state == APP_STATE_RECORDING) {
        snprintf(
            step_buf,
            sizeof(step_buf),
            "Step 2 of 3: Recording %s  ->  Step 3: Save MP4",
            sr_capture_source_label(app->source)
        );
    } else if (app->state == APP_STATE_PAUSED) {
        snprintf(
            step_buf,
            sizeof(step_buf),
            "Step 2 of 3: Paused (%s)  ->  Resume or Stop to Save MP4",
            sr_capture_source_label(app->source)
        );
    } else if (busy_final) {
        snprintf(step_buf, sizeof(step_buf), "Step 3 of 3: Finalizing MP4 video...");
    } else if (app->has_unsaved_recording) {
        snprintf(step_buf, sizeof(step_buf), "Step 3 of 3: Unsaved MP4 ready — save or discard below");
    } else {
        snprintf(
            step_buf,
            sizeof(step_buf),
            "Step 1 of 3: Choose target & audio (%s)  ->  2. Record  ->  3. Save MP4",
            sr_capture_source_label(app->source)
        );
    }
    gtk_label_set_text(GTK_LABEL(app->workflow_step_label), step_buf);

    char rec_label[96];
    GtkStyleContext *rec_ctx = gtk_widget_get_style_context(app->btn_record);
    if (idle) {
        if (app->source == SR_SOURCE_REGION) {
            snprintf(
                rec_label,
                sizeof(rec_label),
                app->selected_region.valid ? "●  Start Recording Area (%s)" : "●  Select Area & Record (%s)",
                k_rec
            );
        } else {
            snprintf(rec_label, sizeof(rec_label), "●  Start Recording (%s)", k_rec);
        }
        gtk_style_context_remove_class(rec_ctx, "sr-stop-btn");
        gtk_style_context_add_class(rec_ctx, "sr-rec-btn");
        gtk_widget_set_sensitive(app->btn_record, TRUE);
        gtk_widget_set_sensitive(app->btn_pause, FALSE);
        gtk_widget_hide(app->btn_pause);
    } else if (countdown) {
        snprintf(rec_label, sizeof(rec_label), "Cancel Countdown (%ds)", app->countdown_remaining);
        gtk_style_context_remove_class(rec_ctx, "sr-rec-btn");
        gtk_style_context_add_class(rec_ctx, "sr-stop-btn");
        gtk_widget_set_sensitive(app->btn_record, TRUE);
        gtk_widget_set_sensitive(app->btn_pause, FALSE);
        gtk_widget_hide(app->btn_pause);
    } else if (busy_final) {
        snprintf(rec_label, sizeof(rec_label), "Encoding MP4...");
        gtk_widget_set_sensitive(app->btn_record, FALSE);
        gtk_widget_set_sensitive(app->btn_pause, FALSE);
        gtk_widget_hide(app->btn_pause);
    } else if (active_rec) {
        snprintf(rec_label, sizeof(rec_label), "■  Stop & Save MP4 (%s)", k_rec);
        gtk_style_context_remove_class(rec_ctx, "sr-rec-btn");
        gtk_style_context_add_class(rec_ctx, "sr-stop-btn");
        gtk_widget_set_sensitive(app->btn_record, TRUE);
        gtk_widget_set_sensitive(app->btn_pause, TRUE);
        gtk_widget_show(app->btn_pause);

        char pause_lbl[64];
        snprintf(
            pause_lbl,
            sizeof(pause_lbl),
            "%s (%s)",
            app->state == APP_STATE_PAUSED ? "Resume" : "Pause",
            k_pause
        );
        gtk_button_set_label(GTK_BUTTON(app->btn_pause), pause_lbl);
    }
    gtk_button_set_label(GTK_BUTTON(app->btn_record), rec_label);

    gtk_label_set_text(GTK_LABEL(app->lbl_sys_shortcut), k_sys);
    gtk_label_set_text(GTK_LABEL(app->lbl_mic_shortcut), k_mic);
    gtk_label_set_text(GTK_LABEL(app->lbl_cur_shortcut), k_cur);
}

static void on_source_radio_toggled(GtkToggleButton *btn, gpointer user_data) {
    if (!gtk_toggle_button_get_active(btn)) return;
    ScreenRecApp *app = (ScreenRecApp *)user_data;
    if (GTK_WIDGET(btn) == app->btn_src_screen) app->source = SR_SOURCE_SCREEN;
    else if (GTK_WIDGET(btn) == app->btn_src_window) app->source = SR_SOURCE_WINDOW;
    else if (GTK_WIDGET(btn) == app->btn_src_browser) app->source = SR_SOURCE_BROWSER;
    else app->source = SR_SOURCE_REGION;

    if (app->source == SR_SOURCE_WINDOW || app->source == SR_SOURCE_BROWSER) {
        refresh_x11_window_list(app);
    }
    update_ui_state(app);
}

static void on_pick_region_clicked(GtkButton *b, gpointer user_data) {
    (void)b;
    ScreenRecApp *app = (ScreenRecApp *)user_data;
    if (app->state != APP_STATE_IDLE) return;
    SrRegionRect picked = {0};
    if (open_region_selection_overlay(app, &picked)) {
        app->selected_region = picked;
        gtk_label_set_text(GTK_LABEL(app->status_label), "Custom recording area selected.");
    } else {
        gtk_label_set_text(GTK_LABEL(app->status_label), "Area selection canceled.");
    }
    update_ui_state(app);
}

static void on_clear_region_clicked(GtkButton *b, gpointer user_data) {
    (void)b;
    ScreenRecApp *app = (ScreenRecApp *)user_data;
    if (app->state != APP_STATE_IDLE) return;
    memset(&app->selected_region, 0, sizeof(app->selected_region));
    update_ui_state(app);
}

static void on_refresh_windows_clicked(GtkButton *b, gpointer user_data) {
    (void)b;
    refresh_x11_window_list((ScreenRecApp *)user_data);
}

static void on_sys_audio_toggled(GtkToggleButton *b, gpointer user_data) {
    ScreenRecApp *app = (ScreenRecApp *)user_data;
    app->system_audio = gtk_toggle_button_get_active(b);
}

static void on_mic_audio_toggled(GtkToggleButton *b, gpointer user_data) {
    ScreenRecApp *app = (ScreenRecApp *)user_data;
    app->mic_audio = gtk_toggle_button_get_active(b);
    update_ui_state(app);
}

static void on_cursor_toggled(GtkToggleButton *b, gpointer user_data) {
    ScreenRecApp *app = (ScreenRecApp *)user_data;
    app->include_cursor = gtk_toggle_button_get_active(b);
}

static void on_countdown_toggled(GtkToggleButton *b, gpointer user_data) {
    ScreenRecApp *app = (ScreenRecApp *)user_data;
    app->countdown_seconds = gtk_toggle_button_get_active(b) ? 3 : 0;
}

static void on_display_details_toggled(GtkToggleButton *b, gpointer user_data) {
    ScreenRecApp *app = (ScreenRecApp *)user_data;
    gboolean open = gtk_toggle_button_get_active(b);
    gtk_revealer_set_reveal_child(GTK_REVEALER(app->display_detail_revealer), open);
    gtk_button_set_label(GTK_BUTTON(app->btn_display_details), open ? "Hide Details" : "Details");
}

static void on_save_again_clicked(GtkButton *b, gpointer user_data) {
    (void)b;
    ScreenRecApp *app = (ScreenRecApp *)user_data;
    if (app->state != APP_STATE_IDLE || !app->has_unsaved_recording) return;
    prompt_save_mp4_dialog(app);
}

static void on_discard_temp_clicked(GtkButton *b, gpointer user_data) {
    (void)b;
    ScreenRecApp *app = (ScreenRecApp *)user_data;
    if (app->temp_mp4_path[0]) {
        unlink(app->temp_mp4_path);
        app->temp_mp4_path[0] = '\0';
    }
    app->has_unsaved_recording    = false;
    app->unsaved_mp4_bytes        = 0;
    app->unsaved_duration_seconds = 0;
    gtk_widget_hide(app->saved_box);
    gtk_label_set_text(GTK_LABEL(app->status_label), "Unsaved recording discarded.");
    update_ui_state(app);
}

static void on_play_saved_clicked(GtkButton *b, gpointer user_data) {
    (void)b;
    ScreenRecApp *app = (ScreenRecApp *)user_data;
    if (!app->last_saved_mp4_path[0]) return;
    gchar *uri = g_filename_to_uri(app->last_saved_mp4_path, NULL, NULL);
    if (uri) {
        gtk_show_uri_on_window(GTK_WINDOW(app->window), uri, GDK_CURRENT_TIME, NULL);
        g_free(uri);
    }
}

static void on_record_clicked(GtkButton *b, gpointer user_data) {
    (void)b;
    start_or_stop_recording((ScreenRecApp *)user_data);
}

static void on_pause_clicked(GtkButton *b, gpointer user_data) {
    (void)b;
    pause_or_resume_recording((ScreenRecApp *)user_data);
}

static void on_open_saved_folder_clicked(GtkButton *b, gpointer user_data) {
    (void)b;
    ScreenRecApp *app = (ScreenRecApp *)user_data;
    if (!app->last_saved_mp4_path[0]) return;
    gchar *dir = g_path_get_dirname(app->last_saved_mp4_path);
    if (dir) {
        gchar *uri = g_filename_to_uri(dir, NULL, NULL);
        if (uri) {
            gtk_show_uri_on_window(GTK_WINDOW(app->window), uri, GDK_CURRENT_TIME, NULL);
            g_free(uri);
        }
        g_free(dir);
    }
}

static bool accel_matches_event(const char *accel, GdkEventKey *ev) {
    guint keyval = 0;
    GdkModifierType mods = 0;
    gtk_accelerator_parse(accel, &keyval, &mods);
    if (keyval == 0) return false;
    GdkModifierType clean = ev->state & gtk_accelerator_get_default_mod_mask();
    return (gdk_keyval_to_lower(ev->keyval) == gdk_keyval_to_lower(keyval)) && (clean == mods);
}

static gboolean on_window_key_press(GtkWidget *widget, GdkEventKey *ev, gpointer user_data) {
    (void)widget;
    ScreenRecApp *app = (ScreenRecApp *)user_data;

    if (accel_matches_event(app->shortcuts.toggle_record, ev)) {
        start_or_stop_recording(app);
        return TRUE;
    }
    if (accel_matches_event(app->shortcuts.toggle_pause, ev)) {
        pause_or_resume_recording(app);
        return TRUE;
    }
    if (app->state == APP_STATE_IDLE) {
        if (accel_matches_event(app->shortcuts.toggle_sys_audio, ev)) {
            gtk_toggle_button_set_active(GTK_TOGGLE_BUTTON(app->chk_sys_audio), !app->system_audio);
            return TRUE;
        }
        if (accel_matches_event(app->shortcuts.toggle_mic, ev)) {
            gtk_toggle_button_set_active(GTK_TOGGLE_BUTTON(app->chk_mic_audio), !app->mic_audio);
            return TRUE;
        }
        if (accel_matches_event(app->shortcuts.toggle_cursor, ev)) {
            gtk_toggle_button_set_active(GTK_TOGGLE_BUTTON(app->chk_cursor), !app->include_cursor);
            return TRUE;
        }
    }
    return FALSE;
}

static void on_shortcuts_dialog_clicked(GtkButton *b, gpointer user_data) {
    (void)b;
    ScreenRecApp *app = (ScreenRecApp *)user_data;

    GtkWidget *dlg = gtk_dialog_new_with_buttons(
        "Keyboard Shortcuts",
        GTK_WINDOW(app->window),
        GTK_DIALOG_MODAL | GTK_DIALOG_DESTROY_WITH_PARENT,
        "Reset Defaults",
        100,
        "_Cancel",
        GTK_RESPONSE_CANCEL,
        "_Save Shortcuts",
        GTK_RESPONSE_ACCEPT,
        NULL
    );
    gtk_window_set_default_size(GTK_WINDOW(dlg), 420, 260);

    GtkWidget *content = gtk_dialog_get_content_area(GTK_DIALOG(dlg));
    GtkWidget *grid = gtk_grid_new();
    gtk_grid_set_row_spacing(GTK_GRID(grid), 10);
    gtk_grid_set_column_spacing(GTK_GRID(grid), 14);
    gtk_widget_set_margin_start(grid, 16);
    gtk_widget_set_margin_end(grid, 16);
    gtk_widget_set_margin_top(grid, 14);
    gtk_widget_set_margin_bottom(grid, 14);

    const char *labels[5] = {
        "Start / Stop Recording:",
        "Pause / Resume:",
        "Toggle System Audio:",
        "Toggle Microphone:",
        "Toggle Mouse Cursor:",
    };
    const char *vals[5] = {
        app->shortcuts.toggle_record,
        app->shortcuts.toggle_pause,
        app->shortcuts.toggle_sys_audio,
        app->shortcuts.toggle_mic,
        app->shortcuts.toggle_cursor,
    };

    GtkWidget *entries[5];
    for (int i = 0; i < 5; i++) {
        GtkWidget *lbl = gtk_label_new(labels[i]);
        gtk_widget_set_halign(lbl, GTK_ALIGN_START);
        entries[i] = gtk_entry_new();
        gtk_entry_set_text(GTK_ENTRY(entries[i]), vals[i]);
        gtk_grid_attach(GTK_GRID(grid), lbl, 0, i, 1, 1);
        gtk_grid_attach(GTK_GRID(grid), entries[i], 1, i, 1, 1);
    }
    gtk_container_add(GTK_CONTAINER(content), grid);
    gtk_widget_show_all(dlg);

    gint resp = gtk_dialog_run(GTK_DIALOG(dlg));
    if (resp == 100) {
        sr_shortcuts_init_defaults(&app->shortcuts);
        ensure_parent_dir(app->shortcuts_path);
        sr_shortcuts_save(app->shortcuts_path, &app->shortcuts);
#ifdef GDK_WINDOWING_X11
        register_x11_global_hotkeys(app);
#endif
        update_ui_state(app);
    } else if (resp == GTK_RESPONSE_ACCEPT) {
        SrShortcutConfig next;
        snprintf(next.toggle_record, sizeof(next.toggle_record), "%s", gtk_entry_get_text(GTK_ENTRY(entries[0])));
        snprintf(next.toggle_pause, sizeof(next.toggle_pause), "%s", gtk_entry_get_text(GTK_ENTRY(entries[1])));
        snprintf(next.toggle_sys_audio, sizeof(next.toggle_sys_audio), "%s", gtk_entry_get_text(GTK_ENTRY(entries[2])));
        snprintf(next.toggle_mic, sizeof(next.toggle_mic), "%s", gtk_entry_get_text(GTK_ENTRY(entries[3])));
        snprintf(next.toggle_cursor, sizeof(next.toggle_cursor), "%s", gtk_entry_get_text(GTK_ENTRY(entries[4])));

        if (sr_shortcuts_validate_no_duplicates(&next)) {
            app->shortcuts = next;
            ensure_parent_dir(app->shortcuts_path);
            sr_shortcuts_save(app->shortcuts_path, &app->shortcuts);
#ifdef GDK_WINDOWING_X11
            register_x11_global_hotkeys(app);
#endif
            update_ui_state(app);
        } else {
            gtk_label_set_text(
                GTK_LABEL(app->status_label),
                "Shortcut update rejected: duplicate or empty accelerator keys."
            );
        }
    }
    gtk_widget_destroy(dlg);
}

typedef enum {
    WIN_ICON_MINIMIZE = 0,
    WIN_ICON_RESTORE  = 1,
    WIN_ICON_MAXIMIZE = 2,
    WIN_ICON_CLOSE    = 3
} WinCtrlIcon;

static gboolean draw_win_ctrl_icon(GtkWidget *area, cairo_t *cr, gpointer user_data) {
    (void)area;
    WinCtrlIcon icon = (WinCtrlIcon)(intptr_t)user_data;

    GtkWidget *parent = gtk_widget_get_parent(area);
    bool hover = parent && (gtk_widget_get_state_flags(parent) & GTK_STATE_FLAG_PRELIGHT);

    if (icon == WIN_ICON_CLOSE && hover) {
        cairo_set_source_rgb(cr, 1.0, 1.0, 1.0);
    } else {
        cairo_set_source_rgb(cr, 0.12, 0.16, 0.23);
    }

    cairo_set_line_width(cr, 1.6);
    cairo_set_line_cap(cr, CAIRO_LINE_CAP_ROUND);
    cairo_set_line_join(cr, CAIRO_LINE_JOIN_MITER);

    switch (icon) {
        case WIN_ICON_MINIMIZE:
            cairo_move_to(cr, 3.0, 9.5);
            cairo_line_to(cr, 11.0, 9.5);
            cairo_stroke(cr);
            break;
        case WIN_ICON_RESTORE:
            cairo_rectangle(cr, 5.5, 2.5, 6.0, 6.0);
            cairo_stroke(cr);
            cairo_rectangle(cr, 2.5, 5.5, 6.0, 6.0);
            cairo_stroke(cr);
            break;
        case WIN_ICON_MAXIMIZE:
            cairo_rectangle(cr, 2.5, 2.5, 9.0, 9.0);
            cairo_stroke(cr);
            cairo_move_to(cr, 2.5, 4.5);
            cairo_line_to(cr, 11.5, 4.5);
            cairo_stroke(cr);
            break;
        case WIN_ICON_CLOSE:
            cairo_move_to(cr, 3.5, 3.5);
            cairo_line_to(cr, 10.5, 10.5);
            cairo_move_to(cr, 10.5, 3.5);
            cairo_line_to(cr, 3.5, 10.5);
            cairo_stroke(cr);
            break;
    }
    return TRUE;
}

static GtkWidget *make_win_ctrl_button(WinCtrlIcon icon, const char *tooltip) {
    GtkWidget *btn = gtk_button_new();
    gtk_widget_set_size_request(btn, 28, 28);
    gtk_widget_set_can_focus(btn, FALSE);
    gtk_widget_set_tooltip_text(btn, tooltip);
    gtk_style_context_add_class(gtk_widget_get_style_context(btn), "sr-win-btn");
    if (icon == WIN_ICON_CLOSE) {
        gtk_style_context_add_class(gtk_widget_get_style_context(btn), "sr-win-close-btn");
    }

    GtkWidget *da = gtk_drawing_area_new();
    gtk_widget_set_size_request(da, 14, 14);
    gtk_widget_set_halign(da, GTK_ALIGN_CENTER);
    gtk_widget_set_valign(da, GTK_ALIGN_CENTER);
    g_signal_connect(da, "draw", G_CALLBACK(draw_win_ctrl_icon), (gpointer)(intptr_t)icon);
    gtk_container_add(GTK_CONTAINER(btn), da);
    return btn;
}

static void on_win_minimize_clicked(GtkButton *b, gpointer user_data) {
    (void)b;
    ScreenRecApp *app = (ScreenRecApp *)user_data;
    gtk_window_iconify(GTK_WINDOW(app->window));
}

static void on_win_restore_clicked(GtkButton *b, gpointer user_data) {
    (void)b;
    ScreenRecApp *app = (ScreenRecApp *)user_data;
    gtk_window_unmaximize(GTK_WINDOW(app->window));
    gtk_window_resize(GTK_WINDOW(app->window), 660, 560);
}

static void on_win_maximize_clicked(GtkButton *b, gpointer user_data) {
    (void)b;
    ScreenRecApp *app = (ScreenRecApp *)user_data;
    gtk_window_maximize(GTK_WINDOW(app->window));
}

static void on_win_close_clicked(GtkButton *b, gpointer user_data) {
    (void)b;
    ScreenRecApp *app = (ScreenRecApp *)user_data;
    gtk_window_close(GTK_WINDOW(app->window));
}

static gboolean on_window_state_event(GtkWidget *w, GdkEventWindowState *ev, gpointer user_data) {
    (void)w;
    ScreenRecApp *app = (ScreenRecApp *)user_data;
    bool maximized = (ev->new_window_state & GDK_WINDOW_STATE_MAXIMIZED) != 0;
    app->is_maximized = maximized;

    if (app->btn_win_maximize && app->btn_win_restore) {
        GtkStyleContext *max_ctx = gtk_widget_get_style_context(app->btn_win_maximize);
        GtkStyleContext *res_ctx = gtk_widget_get_style_context(app->btn_win_restore);
        if (maximized) {
            gtk_style_context_add_class(max_ctx, "sr-win-btn-active");
            gtk_style_context_remove_class(res_ctx, "sr-win-btn-active");
        } else {
            gtk_style_context_remove_class(max_ctx, "sr-win-btn-active");
            gtk_style_context_add_class(res_ctx, "sr-win-btn-active");
        }
    }
    return FALSE;
}

static void build_gtk_ui(ScreenRecApp *app) {
    GtkCssProvider *css = gtk_css_provider_new();
    gtk_css_provider_load_from_data(css, APP_CSS, -1, NULL);
    gtk_style_context_add_provider_for_screen(
        gdk_screen_get_default(),
        GTK_STYLE_PROVIDER(css),
        GTK_STYLE_PROVIDER_PRIORITY_APPLICATION
    );
    g_object_unref(css);

    app->window = gtk_window_new(GTK_WINDOW_TOPLEVEL);
    gtk_window_set_title(GTK_WINDOW(app->window), "ScreenRec");
    gtk_window_set_default_size(GTK_WINDOW(app->window), 660, 560);
    gtk_window_set_resizable(GTK_WINDOW(app->window), TRUE);
    gtk_window_set_position(GTK_WINDOW(app->window), GTK_WIN_POS_CENTER);
    gtk_window_set_icon_name(GTK_WINDOW(app->window), "screenrec");

    app->header_bar = gtk_header_bar_new();
    gtk_header_bar_set_show_close_button(GTK_HEADER_BAR(app->header_bar), FALSE);
    gtk_header_bar_set_title(GTK_HEADER_BAR(app->header_bar), "ScreenRec");

    char subtitle[160];
    snprintf(
        subtitle,
        sizeof(subtitle),
        "%s · MP4 (H.264 / AAC)",
        app->display_info.label
    );
    gtk_header_bar_set_subtitle(GTK_HEADER_BAR(app->header_bar), subtitle);

    app->timer_label = gtk_label_new("00:00");
    gtk_style_context_add_class(gtk_widget_get_style_context(app->timer_label), "sr-mono");
    gtk_header_bar_pack_start(GTK_HEADER_BAR(app->header_bar), app->timer_label);

    char ver_badge[32];
    snprintf(ver_badge, sizeof(ver_badge), "v%s", SCREENREC_VERSION);
    GtkWidget *lbl_ver = gtk_label_new(ver_badge);
    gtk_style_context_add_class(gtk_widget_get_style_context(lbl_ver), "sr-kbd");
    gtk_header_bar_pack_start(GTK_HEADER_BAR(app->header_bar), lbl_ver);

    GtkWidget *win_ctrl_box = gtk_box_new(GTK_ORIENTATION_HORIZONTAL, 4);
    app->btn_win_minimize = make_win_ctrl_button(WIN_ICON_MINIMIZE, "Minimize");
    app->btn_win_restore  = make_win_ctrl_button(WIN_ICON_RESTORE, "Restore");
    app->btn_win_maximize = make_win_ctrl_button(WIN_ICON_MAXIMIZE, "Maximize");
    app->btn_win_close    = make_win_ctrl_button(WIN_ICON_CLOSE, "Close");
    gtk_style_context_add_class(gtk_widget_get_style_context(app->btn_win_restore), "sr-win-btn-active");

    g_signal_connect(app->btn_win_minimize, "clicked", G_CALLBACK(on_win_minimize_clicked), app);
    g_signal_connect(app->btn_win_restore, "clicked", G_CALLBACK(on_win_restore_clicked), app);
    g_signal_connect(app->btn_win_maximize, "clicked", G_CALLBACK(on_win_maximize_clicked), app);
    g_signal_connect(app->btn_win_close, "clicked", G_CALLBACK(on_win_close_clicked), app);

    gtk_box_pack_start(GTK_BOX(win_ctrl_box), app->btn_win_minimize, FALSE, FALSE, 0);
    gtk_box_pack_start(GTK_BOX(win_ctrl_box), app->btn_win_restore, FALSE, FALSE, 0);
    gtk_box_pack_start(GTK_BOX(win_ctrl_box), app->btn_win_maximize, FALSE, FALSE, 0);
    gtk_box_pack_start(GTK_BOX(win_ctrl_box), app->btn_win_close, FALSE, FALSE, 0);
    gtk_header_bar_pack_end(GTK_HEADER_BAR(app->header_bar), win_ctrl_box);

    GtkWidget *btn_shortcuts = gtk_button_new_with_label("Shortcuts");
    g_signal_connect(btn_shortcuts, "clicked", G_CALLBACK(on_shortcuts_dialog_clicked), app);
    gtk_header_bar_pack_end(GTK_HEADER_BAR(app->header_bar), btn_shortcuts);

    gtk_window_set_titlebar(GTK_WINDOW(app->window), app->header_bar);
    g_signal_connect(app->window, "window-state-event", G_CALLBACK(on_window_state_event), app);

    GtkWidget *root_box = gtk_box_new(GTK_ORIENTATION_VERTICAL, 10);
    gtk_widget_set_margin_start(root_box, 14);
    gtk_widget_set_margin_end(root_box, 14);
    gtk_widget_set_margin_top(root_box, 10);
    gtk_widget_set_margin_bottom(root_box, 12);
    gtk_container_add(GTK_CONTAINER(app->window), root_box);

    /* Compact Environment Strip + Collapsible Technical Details + 3-Step Workflow Label */
    GtkWidget *banner = gtk_box_new(GTK_ORIENTATION_VERTICAL, 4);
    gtk_style_context_add_class(gtk_widget_get_style_context(banner), "sr-banner");

    GtkWidget *banner_top = gtk_box_new(GTK_ORIENTATION_HORIZONTAL, 8);
    char badge_text[220];
    snprintf(
        badge_text,
        sizeof(badge_text),
        "Display: %s",
        app->display_info.label
    );
    app->display_badge_label = gtk_label_new(badge_text);
    gtk_widget_set_halign(app->display_badge_label, GTK_ALIGN_START);
    gtk_style_context_add_class(gtk_widget_get_style_context(app->display_badge_label), "sr-section");

    app->btn_display_details = gtk_toggle_button_new_with_label("Details");
    g_signal_connect(app->btn_display_details, "toggled", G_CALLBACK(on_display_details_toggled), app);

    gtk_box_pack_start(GTK_BOX(banner_top), app->display_badge_label, TRUE, TRUE, 0);
    gtk_box_pack_end(GTK_BOX(banner_top), app->btn_display_details, FALSE, FALSE, 0);
    gtk_box_pack_start(GTK_BOX(banner), banner_top, FALSE, FALSE, 0);

    app->display_detail_revealer = gtk_revealer_new();
    gtk_revealer_set_transition_type(GTK_REVEALER(app->display_detail_revealer), GTK_REVEALER_TRANSITION_TYPE_SLIDE_DOWN);
    gtk_revealer_set_reveal_child(GTK_REVEALER(app->display_detail_revealer), FALSE);

    char detail_text[320];
    snprintf(
        detail_text,
        sizeof(detail_text),
        "Backend: %s · %s",
        app->display_info.backend,
        app->display_info.detected_via
    );
    app->display_detail_label = gtk_label_new(detail_text);
    gtk_widget_set_halign(app->display_detail_label, GTK_ALIGN_START);
    gtk_label_set_ellipsize(GTK_LABEL(app->display_detail_label), PANGO_ELLIPSIZE_END);
    gtk_style_context_add_class(gtk_widget_get_style_context(app->display_detail_label), "sr-muted");
    gtk_container_add(GTK_CONTAINER(app->display_detail_revealer), app->display_detail_label);
    gtk_box_pack_start(GTK_BOX(banner), app->display_detail_revealer, FALSE, FALSE, 0);

    app->workflow_step_label = gtk_label_new("Step 1 of 3: Choose target & audio  ->  2. Record  ->  3. Save MP4");
    gtk_widget_set_halign(app->workflow_step_label, GTK_ALIGN_START);
    gtk_label_set_ellipsize(GTK_LABEL(app->workflow_step_label), PANGO_ELLIPSIZE_END);
    gtk_style_context_add_class(gtk_widget_get_style_context(app->workflow_step_label), "sr-muted");
    gtk_box_pack_start(GTK_BOX(banner), app->workflow_step_label, FALSE, FALSE, 0);

    gtk_box_pack_start(GTK_BOX(root_box), banner, FALSE, FALSE, 0);

    /* Card 1: Capture Source */
    GtkWidget *src_card = gtk_box_new(GTK_ORIENTATION_VERTICAL, 8);
    gtk_style_context_add_class(gtk_widget_get_style_context(src_card), "sr-card");

    GtkWidget *src_hdr = gtk_label_new("1. Capture Target");
    gtk_widget_set_halign(src_hdr, GTK_ALIGN_START);
    gtk_style_context_add_class(gtk_widget_get_style_context(src_hdr), "sr-section");
    gtk_box_pack_start(GTK_BOX(src_card), src_hdr, FALSE, FALSE, 0);

    GtkWidget *radio_grid = gtk_grid_new();
    gtk_grid_set_row_spacing(GTK_GRID(radio_grid), 8);
    gtk_grid_set_column_spacing(GTK_GRID(radio_grid), 8);
    gtk_grid_set_column_homogeneous(GTK_GRID(radio_grid), TRUE);

    app->btn_src_screen  = gtk_radio_button_new_with_label(NULL, "Entire Screen");
    app->btn_src_window  = gtk_radio_button_new_with_label_from_widget(
        GTK_RADIO_BUTTON(app->btn_src_screen),
        "App Window"
    );
    app->btn_src_browser = gtk_radio_button_new_with_label_from_widget(
        GTK_RADIO_BUTTON(app->btn_src_screen),
        "Browser Tab / Window"
    );
    app->btn_src_region  = gtk_radio_button_new_with_label_from_widget(
        GTK_RADIO_BUTTON(app->btn_src_screen),
        "Select Area"
    );

    GtkWidget *seg_btns[4] = {
        app->btn_src_screen,
        app->btn_src_window,
        app->btn_src_browser,
        app->btn_src_region,
    };
    for (int i = 0; i < 4; i++) {
        gtk_toggle_button_set_mode(GTK_TOGGLE_BUTTON(seg_btns[i]), FALSE);
        gtk_style_context_add_class(gtk_widget_get_style_context(seg_btns[i]), "sr-seg-btn");
        g_signal_connect(seg_btns[i], "toggled", G_CALLBACK(on_source_radio_toggled), app);
        gtk_grid_attach(GTK_GRID(radio_grid), seg_btns[i], i % 2, i / 2, 1, 1);
    }
    gtk_toggle_button_set_active(GTK_TOGGLE_BUTTON(app->btn_src_screen), TRUE);
    gtk_box_pack_start(GTK_BOX(src_card), radio_grid, FALSE, FALSE, 0);

    app->window_picker_box = gtk_box_new(GTK_ORIENTATION_HORIZONTAL, 8);
    gtk_widget_set_no_show_all(app->window_picker_box, TRUE);
    app->window_combo      = gtk_combo_box_text_new();
    gtk_widget_set_no_show_all(app->window_combo, TRUE);
    gtk_widget_set_hexpand(app->window_combo, TRUE);
    app->window_refresh_btn = gtk_button_new_with_label("Refresh");
    gtk_widget_set_no_show_all(app->window_refresh_btn, TRUE);
    g_signal_connect(app->window_refresh_btn, "clicked", G_CALLBACK(on_refresh_windows_clicked), app);
    app->window_hint_label = gtk_label_new(
        "Your system Wayland dialog will let you choose the application window on Start."
    );
    gtk_widget_set_no_show_all(app->window_hint_label, TRUE);
    gtk_widget_set_halign(app->window_hint_label, GTK_ALIGN_START);
    gtk_label_set_ellipsize(GTK_LABEL(app->window_hint_label), PANGO_ELLIPSIZE_END);
    gtk_style_context_add_class(gtk_widget_get_style_context(app->window_hint_label), "sr-muted");
    gtk_box_pack_start(GTK_BOX(app->window_picker_box), app->window_combo, TRUE, TRUE, 0);
    gtk_box_pack_start(GTK_BOX(app->window_picker_box), app->window_refresh_btn, FALSE, FALSE, 0);
    gtk_box_pack_start(GTK_BOX(app->window_picker_box), app->window_hint_label, TRUE, TRUE, 0);
    gtk_box_pack_start(GTK_BOX(src_card), app->window_picker_box, FALSE, FALSE, 0);

    app->region_picker_box = gtk_box_new(GTK_ORIENTATION_HORIZONTAL, 8);
    gtk_widget_set_no_show_all(app->region_picker_box, TRUE);
    app->region_summary_label = gtk_label_new(
        "No area drawn — click 'Draw Area...' or start to select"
    );
    gtk_widget_set_halign(app->region_summary_label, GTK_ALIGN_START);
    gtk_label_set_ellipsize(GTK_LABEL(app->region_summary_label), PANGO_ELLIPSIZE_END);
    gtk_style_context_add_class(gtk_widget_get_style_context(app->region_summary_label), "sr-muted");
    app->btn_pick_region  = gtk_button_new_with_label("Draw Area...");
    app->btn_clear_region = gtk_button_new_with_label("Reset");
    g_signal_connect(app->btn_pick_region, "clicked", G_CALLBACK(on_pick_region_clicked), app);
    g_signal_connect(app->btn_clear_region, "clicked", G_CALLBACK(on_clear_region_clicked), app);
    gtk_widget_show(app->region_summary_label);
    gtk_widget_show(app->btn_pick_region);
    gtk_widget_show(app->btn_clear_region);
    gtk_box_pack_start(GTK_BOX(app->region_picker_box), app->region_summary_label, TRUE, TRUE, 0);
    gtk_box_pack_start(GTK_BOX(app->region_picker_box), app->btn_pick_region, FALSE, FALSE, 0);
    gtk_box_pack_start(GTK_BOX(app->region_picker_box), app->btn_clear_region, FALSE, FALSE, 0);
    gtk_box_pack_start(GTK_BOX(src_card), app->region_picker_box, FALSE, FALSE, 0);

    gtk_box_pack_start(GTK_BOX(root_box), src_card, FALSE, FALSE, 0);

    /* Card 2: Audio, Mouse Pointer & Countdown Options */
    GtkWidget *opt_card = gtk_box_new(GTK_ORIENTATION_VERTICAL, 8);
    gtk_style_context_add_class(gtk_widget_get_style_context(opt_card), "sr-card");

    GtkWidget *opt_hdr = gtk_label_new("2. Audio, Pointer & Delay Options");
    gtk_widget_set_halign(opt_hdr, GTK_ALIGN_START);
    gtk_style_context_add_class(gtk_widget_get_style_context(opt_hdr), "sr-section");
    gtk_box_pack_start(GTK_BOX(opt_card), opt_hdr, FALSE, FALSE, 0);

    /* System Audio Row */
    GtkWidget *row_sys = gtk_box_new(GTK_ORIENTATION_HORIZONTAL, 8);
    app->chk_sys_audio = gtk_check_button_new_with_label("Record System Audio (Desktop Output)");
    gtk_toggle_button_set_active(GTK_TOGGLE_BUTTON(app->chk_sys_audio), app->system_audio);
    g_signal_connect(app->chk_sys_audio, "toggled", G_CALLBACK(on_sys_audio_toggled), app);
    app->lbl_sys_shortcut = gtk_label_new(app->shortcuts.toggle_sys_audio);
    gtk_style_context_add_class(gtk_widget_get_style_context(app->lbl_sys_shortcut), "sr-kbd");
    gtk_box_pack_start(GTK_BOX(row_sys), app->chk_sys_audio, TRUE, TRUE, 0);
    gtk_box_pack_end(GTK_BOX(row_sys), app->lbl_sys_shortcut, FALSE, FALSE, 0);
    gtk_box_pack_start(GTK_BOX(opt_card), row_sys, FALSE, FALSE, 0);

    /* Microphone Row + Device Selector (shown only when mic is enabled) */
    GtkWidget *row_mic = gtk_box_new(GTK_ORIENTATION_HORIZONTAL, 8);
    app->chk_mic_audio = gtk_check_button_new_with_label("Record Microphone Voiceover");
    gtk_toggle_button_set_active(GTK_TOGGLE_BUTTON(app->chk_mic_audio), app->mic_audio);
    g_signal_connect(app->chk_mic_audio, "toggled", G_CALLBACK(on_mic_audio_toggled), app);
    app->lbl_mic_shortcut = gtk_label_new(app->shortcuts.toggle_mic);
    gtk_style_context_add_class(gtk_widget_get_style_context(app->lbl_mic_shortcut), "sr-kbd");
    gtk_box_pack_start(GTK_BOX(row_mic), app->chk_mic_audio, TRUE, TRUE, 0);
    gtk_box_pack_end(GTK_BOX(row_mic), app->lbl_mic_shortcut, FALSE, FALSE, 0);
    gtk_box_pack_start(GTK_BOX(opt_card), row_mic, FALSE, FALSE, 0);

    app->mic_combo = gtk_combo_box_text_new();
    gtk_widget_set_no_show_all(app->mic_combo, TRUE);
    for (int i = 0; i < app->audio_info.mic_count; i++) {
        gtk_combo_box_text_append_text(GTK_COMBO_BOX_TEXT(app->mic_combo), app->audio_info.mic_labels[i]);
    }
    gtk_combo_box_set_active(GTK_COMBO_BOX(app->mic_combo), 0);
    gtk_widget_set_sensitive(app->mic_combo, app->mic_audio);
    gtk_box_pack_start(GTK_BOX(opt_card), app->mic_combo, FALSE, FALSE, 0);

    /* Mouse Cursor Row */
    GtkWidget *row_cur = gtk_box_new(GTK_ORIENTATION_HORIZONTAL, 8);
    app->chk_cursor = gtk_check_button_new_with_label("Include Mouse Cursor in Screencast");
    gtk_toggle_button_set_active(GTK_TOGGLE_BUTTON(app->chk_cursor), app->include_cursor);
    g_signal_connect(app->chk_cursor, "toggled", G_CALLBACK(on_cursor_toggled), app);
    app->lbl_cur_shortcut = gtk_label_new(app->shortcuts.toggle_cursor);
    gtk_style_context_add_class(gtk_widget_get_style_context(app->lbl_cur_shortcut), "sr-kbd");
    gtk_box_pack_start(GTK_BOX(row_cur), app->chk_cursor, TRUE, TRUE, 0);
    gtk_box_pack_end(GTK_BOX(row_cur), app->lbl_cur_shortcut, FALSE, FALSE, 0);
    gtk_box_pack_start(GTK_BOX(opt_card), row_cur, FALSE, FALSE, 0);

    /* Optional 3s Pre-Record Countdown Row */
    app->chk_countdown = gtk_check_button_new_with_label("3s Countdown before recording");
    gtk_toggle_button_set_active(GTK_TOGGLE_BUTTON(app->chk_countdown), app->countdown_seconds > 0);
    g_signal_connect(app->chk_countdown, "toggled", G_CALLBACK(on_countdown_toggled), app);
    gtk_box_pack_start(GTK_BOX(opt_card), app->chk_countdown, FALSE, FALSE, 0);

    gtk_box_pack_start(GTK_BOX(root_box), opt_card, FALSE, FALSE, 0);

    /* Card 3: Primary Recording Actions */
    GtkWidget *act_card = gtk_box_new(GTK_ORIENTATION_VERTICAL, 8);
    gtk_style_context_add_class(gtk_widget_get_style_context(act_card), "sr-card");

    GtkWidget *btn_row = gtk_box_new(GTK_ORIENTATION_HORIZONTAL, 10);
    app->btn_record = gtk_button_new_with_label("●  Start Recording (F9)");
    gtk_widget_set_hexpand(app->btn_record, TRUE);
    g_signal_connect(app->btn_record, "clicked", G_CALLBACK(on_record_clicked), app);

    app->btn_pause = gtk_button_new_with_label("Pause (F10)");
    gtk_widget_set_no_show_all(app->btn_pause, TRUE);
    g_signal_connect(app->btn_pause, "clicked", G_CALLBACK(on_pause_clicked), app);

    gtk_box_pack_start(GTK_BOX(btn_row), app->btn_record, TRUE, TRUE, 0);
    gtk_box_pack_start(GTK_BOX(btn_row), app->btn_pause, FALSE, FALSE, 0);
    gtk_box_pack_start(GTK_BOX(act_card), btn_row, FALSE, FALSE, 0);

    app->status_label = gtk_label_new("Ready — exports standard H.264 + AAC .mp4 video.");
    gtk_widget_set_halign(app->status_label, GTK_ALIGN_START);
    gtk_label_set_line_wrap(GTK_LABEL(app->status_label), TRUE);
    gtk_style_context_add_class(gtk_widget_get_style_context(app->status_label), "sr-muted");
    gtk_box_pack_start(GTK_BOX(act_card), app->status_label, FALSE, FALSE, 0);

    app->saved_box = gtk_box_new(GTK_ORIENTATION_HORIZONTAL, 6);
    gtk_widget_set_no_show_all(app->saved_box, TRUE);
    app->saved_path_label = gtk_label_new("");
    gtk_label_set_ellipsize(GTK_LABEL(app->saved_path_label), PANGO_ELLIPSIZE_MIDDLE);
    gtk_widget_set_halign(app->saved_path_label, GTK_ALIGN_START);

    app->btn_save_again   = gtk_button_new_with_label("Save MP4 As...");
    app->btn_discard_temp = gtk_button_new_with_label("Discard");
    app->btn_play_saved   = gtk_button_new_with_label("Play Video");
    app->btn_open_folder  = gtk_button_new_with_label("Open Folder");

    gtk_widget_set_no_show_all(app->btn_save_again, TRUE);
    gtk_widget_set_no_show_all(app->btn_discard_temp, TRUE);
    gtk_widget_set_no_show_all(app->btn_play_saved, TRUE);
    gtk_widget_set_no_show_all(app->btn_open_folder, TRUE);

    g_signal_connect(app->btn_save_again, "clicked", G_CALLBACK(on_save_again_clicked), app);
    g_signal_connect(app->btn_discard_temp, "clicked", G_CALLBACK(on_discard_temp_clicked), app);
    g_signal_connect(app->btn_play_saved, "clicked", G_CALLBACK(on_play_saved_clicked), app);
    g_signal_connect(app->btn_open_folder, "clicked", G_CALLBACK(on_open_saved_folder_clicked), app);

    gtk_widget_show(app->saved_path_label);
    gtk_box_pack_start(GTK_BOX(app->saved_box), app->saved_path_label, TRUE, TRUE, 0);
    gtk_box_pack_end(GTK_BOX(app->saved_box), app->btn_open_folder, FALSE, FALSE, 0);
    gtk_box_pack_end(GTK_BOX(app->saved_box), app->btn_play_saved, FALSE, FALSE, 0);
    gtk_box_pack_end(GTK_BOX(app->saved_box), app->btn_discard_temp, FALSE, FALSE, 0);
    gtk_box_pack_end(GTK_BOX(app->saved_box), app->btn_save_again, FALSE, FALSE, 0);
    gtk_box_pack_start(GTK_BOX(act_card), app->saved_box, FALSE, FALSE, 0);

    gtk_box_pack_start(GTK_BOX(root_box), act_card, FALSE, FALSE, 0);

    g_signal_connect(app->window, "key-press-event", G_CALLBACK(on_window_key_press), app);
    g_signal_connect(app->window, "destroy", G_CALLBACK(on_main_window_destroy), NULL);
}

static bool verify_pixbuf_non_black(GdkPixbuf *pix) {
    if (!pix) return false;
    int w = gdk_pixbuf_get_width(pix);
    int h = gdk_pixbuf_get_height(pix);
    int nch = gdk_pixbuf_get_n_channels(pix);
    int stride = gdk_pixbuf_get_rowstride(pix);
    const guchar *pixels = gdk_pixbuf_get_pixels(pix);
    if (w <= 0 || h <= 0 || nch < 3 || !pixels) return false;

    int bright = 0;
    guchar first_r = pixels[0], first_g = pixels[1], first_b = pixels[2];
    bool varied = false;
    for (int y = 0; y < h; y += 4) {
        const guchar *row = pixels + y * stride;
        for (int x = 0; x < w; x += 4) {
            const guchar *p = row + x * nch;
            if (p[0] > 30 || p[1] > 30 || p[2] > 30) bright++;
            if (p[0] != first_r || p[1] != first_g || p[2] != first_b) varied = true;
        }
    }
    return bright > 20 && varied;
}

static bool record_and_verify_x11_mp4(
    const SrCaptureConfig *cfg_in,
    const char *expected_resolution_substr
) {
    char **ff_argv = sr_build_x11_ffmpeg_argv(cfg_in);
    GPid pid = 0;
    gint in_fd = -1;
    if (!g_spawn_async_with_pipes(
            NULL,
            ff_argv,
            NULL,
            G_SPAWN_SEARCH_PATH | G_SPAWN_DO_NOT_REAP_CHILD,
            NULL,
            NULL,
            &pid,
            &in_fd,
            NULL,
            NULL,
            NULL
        )) {
        sr_free_argv(ff_argv);
        fprintf(stderr, "[SelfTest] Failed to spawn ffmpeg x11grab\n");
        return false;
    }
    sr_free_argv(ff_argv);

    g_usleep(900000);
    ssize_t _w = write(in_fd, "q\n", 2);
    (void)_w;
    close(in_fd);

    int wstatus = 0;
    waitpid(pid, &wstatus, 0);
    g_spawn_close_pid(pid);

    FILE *mp4_fp = fopen(cfg_in->output_mp4_path, "rb");
    if (!mp4_fp) {
        fprintf(stderr, "[SelfTest] Expected MP4 output missing at %s\n", cfg_in->output_mp4_path);
        return false;
    }
    unsigned char hdr[12] = {0};
    size_t nread = fread(hdr, 1, sizeof(hdr), mp4_fp);
    fclose(mp4_fp);

    if (nread < 8 || memcmp(hdr + 4, "ftyp", 4) != 0) {
        unlink(cfg_in->output_mp4_path);
        fprintf(stderr, "[SelfTest] Invalid MP4 ftyp header\n");
        return false;
    }

    if (expected_resolution_substr && expected_resolution_substr[0]) {
        char cmd[512];
        snprintf(cmd, sizeof(cmd), "ffmpeg -i '%s' 2>&1", cfg_in->output_mp4_path);
        FILE *fp = popen(cmd, "r");
        bool found_res = false;
        if (fp) {
            char line[512];
            while (fgets(line, sizeof(line), fp)) {
                if (strstr(line, expected_resolution_substr) != NULL) {
                    found_res = true;
                }
            }
            pclose(fp);
        }
        if (!found_res) {
            unlink(cfg_in->output_mp4_path);
            fprintf(stderr, "[SelfTest] Expected resolution %s not found in MP4\n", expected_resolution_substr);
            return false;
        }
    }

    unlink(cfg_in->output_mp4_path);
    return true;
}

/* Automated headless GUI & X11grab MP4 verification mode (--gui-self-test <out.png>) */
static int run_gui_self_test(ScreenRecApp *app, const char *screenshot_path) {
    gtk_widget_show_all(app->window);
    gtk_widget_hide(app->saved_box);
    update_ui_state(app);

    /* Pump GTK event loop so Xvfb / compositor maps and paints the GTK3 window */
    for (int i = 0; i < 40; i++) {
        while (gtk_events_pending()) gtk_main_iteration_do(FALSE);
        g_usleep(10000);
    }

    /* 1. Verify explicit window controls (Minimize, Restore, Maximize, Close) & resizable window */
    GtkWidget *win_btns[4] = {
        app->btn_win_minimize,
        app->btn_win_restore,
        app->btn_win_maximize,
        app->btn_win_close,
    };
    const char *win_btn_names[4] = { "Minimize", "Restore", "Maximize", "Close" };
    for (int i = 0; i < 4; i++) {
        if (!win_btns[i] || !gtk_widget_get_visible(win_btns[i]) || !gtk_widget_get_mapped(win_btns[i])) {
            fprintf(stderr, "[SelfTest] Window button '%s' missing or not mapped\n", win_btn_names[i]);
            return 1;
        }
        GtkAllocation alloc;
        gtk_widget_get_allocation(win_btns[i], &alloc);
        if (alloc.width < 24 || alloc.height < 24) {
            fprintf(
                stderr,
                "[SelfTest] Window button '%s' allocation too small (%dx%d)\n",
                win_btn_names[i],
                alloc.width,
                alloc.height
            );
            return 1;
        }
    }
    if (!gtk_window_get_resizable(GTK_WINDOW(app->window))) {
        fprintf(stderr, "[SelfTest] Main window is not resizable\n");
        return 1;
    }

    /* Exercise explicit Maximize, Restore, and Minimize buttons */
    gtk_button_clicked(GTK_BUTTON(app->btn_win_maximize));
    for (int i = 0; i < 10; i++) {
        while (gtk_events_pending()) gtk_main_iteration_do(FALSE);
        g_usleep(5000);
    }
    gtk_button_clicked(GTK_BUTTON(app->btn_win_restore));
    for (int i = 0; i < 10; i++) {
        while (gtk_events_pending()) gtk_main_iteration_do(FALSE);
        g_usleep(5000);
    }
    gtk_button_clicked(GTK_BUTTON(app->btn_win_minimize));
    for (int i = 0; i < 5; i++) {
        while (gtk_events_pending()) gtk_main_iteration_do(FALSE);
        g_usleep(5000);
    }
    gtk_window_deiconify(GTK_WINDOW(app->window));
    for (int i = 0; i < 20; i++) {
        while (gtk_events_pending()) gtk_main_iteration_do(FALSE);
        g_usleep(8000);
    }

    /* 1b. Exercise finalize watchdog circuit breaker against a stuck child process */
    {
        char *sleep_argv[] = { "sleep", "30", NULL };
        GPid stuck_pid = 0;
        if (!g_spawn_async(
                NULL,
                sleep_argv,
                NULL,
                G_SPAWN_SEARCH_PATH | G_SPAWN_DO_NOT_REAP_CHILD,
                NULL,
                NULL,
                &stuck_pid,
                NULL
            )) {
            fprintf(stderr, "[SelfTest] Failed to spawn dummy sleep process for watchdog test\n");
            return 1;
        }
        app->ffmpeg_pid     = stuck_pid;
        app->state          = APP_STATE_FINALIZING;
        app->finalize_ticks = 0;
        app->temp_mp4_path[0] = '\0';

        for (int t = 0; t < 5; t++) {
            gboolean cont = on_finalize_watchdog_tick(app);
            if (t < 4 && !cont) {
                fprintf(stderr, "[SelfTest] Finalize watchdog stopped prematurely at tick %d\n", t + 1);
                return 1;
            }
            if (t == 4 && cont) {
                fprintf(stderr, "[SelfTest] Finalize watchdog failed to return G_SOURCE_REMOVE at tick 5\n");
                return 1;
            }
        }
        if (app->state != APP_STATE_IDLE || app->ffmpeg_pid != 0) {
            fprintf(stderr, "[SelfTest] Finalize watchdog did not reset app state or reap stuck process\n");
            return 1;
        }
    }

    /* 2. Exercise all 4 capture targets and new workflow UI toggles programmatically */
    {
        int win_w = 0, win_h = 0;
        gtk_window_get_size(GTK_WINDOW(app->window), &win_w, &win_h);
        if (win_w < 660 || win_h < 560) {
            fprintf(stderr, "[SelfTest] Default window size too small: %dx%d (expected >= 660x560)\n", win_w, win_h);
            return 1;
        }
    }

    {
        const char *badge_txt = gtk_label_get_text(GTK_LABEL(app->display_badge_label));
        const char *step_txt = gtk_label_get_text(GTK_LABEL(app->workflow_step_label));
        const char *rec_lbl = gtk_button_get_label(GTK_BUTTON(app->btn_record));
        if (!badge_txt || strncmp(badge_txt, "Display: ", 9) != 0 || strstr(badge_txt, "Backend:") != NULL) {
            fprintf(stderr, "[SelfTest] Compact display badge unexpected: '%s'\n", badge_txt ? badge_txt : "");
            return 1;
        }
        if (!step_txt || strncmp(step_txt, "Step 1 of 3:", 12) != 0 || strstr(step_txt, "Entire Screen") == NULL) {
            fprintf(stderr, "[SelfTest] Initial workflow_step_label unexpected: '%s'\n", step_txt ? step_txt : "");
            return 1;
        }
        if (!rec_lbl || strstr(rec_lbl, "Start Recording") == NULL) {
            fprintf(stderr, "[SelfTest] Initial btn_record label unexpected: '%s'\n", rec_lbl ? rec_lbl : "");
            return 1;
        }
    }

    if (gtk_widget_get_visible(app->btn_pause) || gtk_widget_get_sensitive(app->btn_pause)) {
        fprintf(stderr, "[SelfTest] Pause button should be hidden and insensitive while idle\n");
        return 1;
    }
    if (gtk_widget_get_visible(app->mic_combo)) {
        fprintf(stderr, "[SelfTest] Mic combo should be hidden when mic_audio is false\n");
        return 1;
    }

    if (gtk_revealer_get_reveal_child(GTK_REVEALER(app->display_detail_revealer))) {
        fprintf(stderr, "[SelfTest] Display details revealer should start collapsed\n");
        return 1;
    }
    gtk_toggle_button_set_active(GTK_TOGGLE_BUTTON(app->btn_display_details), TRUE);
    while (gtk_events_pending()) gtk_main_iteration_do(FALSE);
    {
        const char *det_btn_lbl = gtk_button_get_label(GTK_BUTTON(app->btn_display_details));
        const char *det_lbl = gtk_label_get_text(GTK_LABEL(app->display_detail_label));
        if (!gtk_revealer_get_reveal_child(GTK_REVEALER(app->display_detail_revealer)) ||
            !det_btn_lbl || strcmp(det_btn_lbl, "Hide Details") != 0 ||
            !det_lbl || strstr(det_lbl, "Backend:") == NULL) {
            fprintf(stderr, "[SelfTest] Display details revealer failed to expand cleanly\n");
            return 1;
        }
    }
    gtk_toggle_button_set_active(GTK_TOGGLE_BUTTON(app->btn_display_details), FALSE);
    while (gtk_events_pending()) gtk_main_iteration_do(FALSE);
    {
        const char *det_btn_lbl = gtk_button_get_label(GTK_BUTTON(app->btn_display_details));
        if (gtk_revealer_get_reveal_child(GTK_REVEALER(app->display_detail_revealer)) ||
            !det_btn_lbl || strcmp(det_btn_lbl, "Details") != 0) {
            fprintf(stderr, "[SelfTest] Display details revealer failed to collapse cleanly\n");
            return 1;
        }
    }

    /* Exercise X11 vs Wayland window guidance */
    gtk_toggle_button_set_active(GTK_TOGGLE_BUTTON(app->btn_src_window), TRUE);
    while (gtk_events_pending()) gtk_main_iteration_do(FALSE);
    if (app->source != SR_SOURCE_WINDOW) return 1;
    if (app->display_info.protocol == SR_PROTO_X11) {
        if (!gtk_widget_get_visible(app->window_combo) ||
            !gtk_widget_get_visible(app->window_refresh_btn) ||
            gtk_widget_get_visible(app->window_hint_label)) {
            fprintf(stderr, "[SelfTest] X11 window mode should show combo+refresh and hide Wayland hint\n");
            return 1;
        }
    }

    gtk_toggle_button_set_active(GTK_TOGGLE_BUTTON(app->btn_src_browser), TRUE);
    while (gtk_events_pending()) gtk_main_iteration_do(FALSE);
    if (app->source != SR_SOURCE_BROWSER) return 1;

    {
        SrDisplayProtocol saved_proto = app->display_info.protocol;
        app->display_info.protocol = SR_PROTO_WAYLAND;
        update_ui_state(app);
        const char *wl_browser_hint = gtk_label_get_text(GTK_LABEL(app->window_hint_label));
        if (gtk_widget_get_visible(app->window_combo) ||
            gtk_widget_get_visible(app->window_refresh_btn) ||
            !gtk_widget_get_visible(app->window_hint_label) ||
            !wl_browser_hint || strstr(wl_browser_hint, "browser window") == NULL) {
            fprintf(stderr, "[SelfTest] Wayland browser mode should show plain-language Wayland hint\n");
            app->display_info.protocol = saved_proto;
            return 1;
        }

        gtk_toggle_button_set_active(GTK_TOGGLE_BUTTON(app->btn_src_window), TRUE);
        while (gtk_events_pending()) gtk_main_iteration_do(FALSE);
        const char *wl_app_hint = gtk_label_get_text(GTK_LABEL(app->window_hint_label));
        if (!gtk_widget_get_visible(app->window_hint_label) ||
            !wl_app_hint || strstr(wl_app_hint, "application window") == NULL) {
            fprintf(stderr, "[SelfTest] Wayland app-window mode should show plain-language Wayland hint\n");
            app->display_info.protocol = saved_proto;
            return 1;
        }

        app->display_info.protocol = saved_proto;
        update_ui_state(app);
    }

    /* Exercise Select Area empty vs selected vs reset workflow (preserving cli_test_region) */
    {
        SrRegionRect saved_sel_region = app->selected_region;
        gtk_toggle_button_set_active(GTK_TOGGLE_BUTTON(app->btn_src_region), TRUE);
        while (gtk_events_pending()) gtk_main_iteration_do(FALSE);
        if (app->source != SR_SOURCE_REGION) return 1;

        memset(&app->selected_region, 0, sizeof(app->selected_region));
        update_ui_state(app);
        const char *pick_empty = gtk_button_get_label(GTK_BUTTON(app->btn_pick_region));
        const char *rec_empty  = gtk_button_get_label(GTK_BUTTON(app->btn_record));
        const char *sum_empty  = gtk_label_get_text(GTK_LABEL(app->region_summary_label));
        if (!pick_empty || strcmp(pick_empty, "Draw Area...") != 0 ||
            gtk_widget_get_sensitive(app->btn_clear_region) ||
            !rec_empty || strstr(rec_empty, "Select Area & Record") == NULL ||
            !sum_empty || strstr(sum_empty, "No area drawn") == NULL) {
            fprintf(stderr, "[SelfTest] Select Area without region UI state mismatch\n");
            return 1;
        }

        SrRegionRect demo_area = { 100, 80, 320, 240, true };
        app->selected_region = demo_area;
        update_ui_state(app);
        const char *pick_ready = gtk_button_get_label(GTK_BUTTON(app->btn_pick_region));
        const char *rec_ready  = gtk_button_get_label(GTK_BUTTON(app->btn_record));
        const char *sum_ready  = gtk_label_get_text(GTK_LABEL(app->region_summary_label));
        if (!pick_ready || strcmp(pick_ready, "Redraw Area...") != 0 ||
            !gtk_widget_get_sensitive(app->btn_clear_region) ||
            !rec_ready || strstr(rec_ready, "Start Recording Area") == NULL ||
            !sum_ready || strstr(sum_ready, "320x240 at (100, 80)") == NULL) {
            fprintf(stderr, "[SelfTest] Select Area with valid region UI state mismatch\n");
            return 1;
        }

        gtk_button_clicked(GTK_BUTTON(app->btn_clear_region));
        while (gtk_events_pending()) gtk_main_iteration_do(FALSE);
        if (app->selected_region.valid || gtk_widget_get_sensitive(app->btn_clear_region)) {
            fprintf(stderr, "[SelfTest] Reset Area button failed to clear selected_region\n");
            return 1;
        }
        app->selected_region = saved_sel_region;
    }

    gtk_toggle_button_set_active(GTK_TOGGLE_BUTTON(app->btn_src_screen), TRUE);
    while (gtk_events_pending()) gtk_main_iteration_do(FALSE);
    if (app->source != SR_SOURCE_SCREEN) return 1;

    /* Exercise 3s Countdown state, tick, lock, and cancel */
    gtk_toggle_button_set_active(GTK_TOGGLE_BUTTON(app->chk_countdown), TRUE);
    while (gtk_events_pending()) gtk_main_iteration_do(FALSE);
    if (app->countdown_seconds != 3) {
        fprintf(stderr, "[SelfTest] Countdown toggle did not set 3s\n");
        return 1;
    }
    gtk_button_clicked(GTK_BUTTON(app->btn_record));
    while (gtk_events_pending()) gtk_main_iteration_do(FALSE);
    {
        const char *cd_step = gtk_label_get_text(GTK_LABEL(app->workflow_step_label));
        const char *cd_btn  = gtk_button_get_label(GTK_BUTTON(app->btn_record));
        if (app->state != APP_STATE_COUNTDOWN ||
            app->countdown_remaining != 3 ||
            app->ffmpeg_pid != 0 ||
            !cd_step || strstr(cd_step, "Step 2 of 3: Starting in 3s") == NULL ||
            !cd_btn || strstr(cd_btn, "Cancel Countdown (3s)") == NULL ||
            gtk_widget_get_visible(app->btn_pause) ||
            gtk_widget_get_sensitive(app->btn_src_screen) ||
            gtk_widget_get_sensitive(app->chk_countdown)) {
            fprintf(stderr, "[SelfTest] Countdown start state validation failed\n");
            return 1;
        }
    }
    if (!on_countdown_tick(app) || app->countdown_remaining != 2) {
        fprintf(stderr, "[SelfTest] Countdown tick did not decrement to 2s\n");
        return 1;
    }
    {
        const char *cd_btn2 = gtk_button_get_label(GTK_BUTTON(app->btn_record));
        if (!cd_btn2 || strstr(cd_btn2, "Cancel Countdown (2s)") == NULL) {
            fprintf(stderr, "[SelfTest] Countdown button label did not update to 2s\n");
            return 1;
        }
    }
    gtk_button_clicked(GTK_BUTTON(app->btn_record));
    while (gtk_events_pending()) gtk_main_iteration_do(FALSE);
    {
        const char *cancel_status = gtk_label_get_text(GTK_LABEL(app->status_label));
        if (app->state != APP_STATE_IDLE ||
            app->countdown_remaining != 0 ||
            app->countdown_source_id != 0 ||
            !cancel_status || strcmp(cancel_status, "Countdown canceled.") != 0 ||
            !gtk_widget_get_sensitive(app->btn_src_screen) ||
            !gtk_widget_get_sensitive(app->chk_countdown)) {
            fprintf(stderr, "[SelfTest] Countdown cancel failed to restore idle state cleanly\n");
            return 1;
        }
    }
    gtk_toggle_button_set_active(GTK_TOGGLE_BUTTON(app->chk_countdown), FALSE);
    while (gtk_events_pending()) gtk_main_iteration_do(FALSE);
    if (app->countdown_seconds != 0) {
        fprintf(stderr, "[SelfTest] Countdown toggle did not reset to 0s\n");
        return 1;
    }

    /* Exercise Recording / Paused / Finalizing UI hierarchy and Unsaved MP4 Discard */
    {
        app->state = APP_STATE_RECORDING;
        update_ui_state(app);
        const char *rec_p_lbl = gtk_button_get_label(GTK_BUTTON(app->btn_pause));
        const char *rec_s_lbl = gtk_label_get_text(GTK_LABEL(app->workflow_step_label));
        if (!gtk_widget_get_visible(app->btn_pause) ||
            !gtk_widget_get_sensitive(app->btn_pause) ||
            !rec_p_lbl || strstr(rec_p_lbl, "Pause") == NULL ||
            !rec_s_lbl || strstr(rec_s_lbl, "Step 2 of 3: Recording") == NULL) {
            fprintf(stderr, "[SelfTest] APP_STATE_RECORDING UI hierarchy mismatch\n");
            return 1;
        }

        pause_or_resume_recording(app);
        const char *pau_p_lbl = gtk_button_get_label(GTK_BUTTON(app->btn_pause));
        const char *pau_s_lbl = gtk_label_get_text(GTK_LABEL(app->workflow_step_label));
        if (app->state != APP_STATE_PAUSED ||
            !pau_p_lbl || strstr(pau_p_lbl, "Resume") == NULL ||
            !pau_s_lbl || strstr(pau_s_lbl, "Step 2 of 3: Paused") == NULL) {
            fprintf(stderr, "[SelfTest] APP_STATE_PAUSED UI hierarchy mismatch\n");
            return 1;
        }

        pause_or_resume_recording(app);
        if (app->state != APP_STATE_RECORDING) {
            fprintf(stderr, "[SelfTest] Resume did not return to APP_STATE_RECORDING\n");
            return 1;
        }

        app->state = APP_STATE_FINALIZING;
        update_ui_state(app);
        const char *fin_b_lbl = gtk_button_get_label(GTK_BUTTON(app->btn_record));
        const char *fin_s_lbl = gtk_label_get_text(GTK_LABEL(app->workflow_step_label));
        if (gtk_widget_get_visible(app->btn_pause) ||
            gtk_widget_get_sensitive(app->btn_record) ||
            !fin_b_lbl || strcmp(fin_b_lbl, "Encoding MP4...") != 0 ||
            !fin_s_lbl || strstr(fin_s_lbl, "Step 3 of 3: Finalizing") == NULL) {
            fprintf(stderr, "[SelfTest] APP_STATE_FINALIZING UI hierarchy mismatch\n");
            return 1;
        }

        app->state = APP_STATE_IDLE;
        update_ui_state(app);

        snprintf(
            app->temp_mp4_path,
            sizeof(app->temp_mp4_path),
            "%s/screenrec-selftest-unsaved-%u.mp4",
            g_get_tmp_dir(),
            (unsigned)getpid()
        );
        FILE *tfp = fopen(app->temp_mp4_path, "wb");
        if (!tfp) {
            fprintf(stderr, "[SelfTest] Could not create temp unsaved MP4 file\n");
            return 1;
        }
        char dummy[128] = {0};
        fwrite(dummy, 1, sizeof(dummy), tfp);
        fclose(tfp);

        app->has_unsaved_recording    = true;
        app->unsaved_mp4_bytes        = sizeof(dummy);
        app->unsaved_duration_seconds = 3;
        gtk_widget_hide(app->btn_play_saved);
        gtk_widget_hide(app->btn_open_folder);
        gtk_widget_show(app->btn_save_again);
        gtk_widget_show(app->btn_discard_temp);
        gtk_widget_show(app->saved_box);
        update_ui_state(app);
        const char *unsaved_step = gtk_label_get_text(GTK_LABEL(app->workflow_step_label));
        if (!gtk_widget_get_visible(app->saved_box) ||
            !gtk_widget_get_visible(app->btn_save_again) ||
            !gtk_widget_get_visible(app->btn_discard_temp) ||
            !unsaved_step || strstr(unsaved_step, "Step 3 of 3: Unsaved MP4 ready") == NULL) {
            unlink(app->temp_mp4_path);
            fprintf(stderr, "[SelfTest] Unsaved MP4 recovery bar UI state mismatch\n");
            return 1;
        }

        char kept_path[512];
        snprintf(kept_path, sizeof(kept_path), "%s", app->temp_mp4_path);
        gtk_button_clicked(GTK_BUTTON(app->btn_discard_temp));
        while (gtk_events_pending()) gtk_main_iteration_do(FALSE);
        const char *disc_status = gtk_label_get_text(GTK_LABEL(app->status_label));
        const char *disc_step   = gtk_label_get_text(GTK_LABEL(app->workflow_step_label));
        if (access(kept_path, F_OK) == 0 ||
            app->has_unsaved_recording ||
            app->temp_mp4_path[0] != '\0' ||
            gtk_widget_get_visible(app->saved_box) ||
            !disc_status || strcmp(disc_status, "Unsaved recording discarded.") != 0 ||
            !disc_step || strncmp(disc_step, "Step 1 of 3:", 12) != 0) {
            unlink(kept_path);
            fprintf(stderr, "[SelfTest] Discard unsaved MP4 failed\n");
            return 1;
        }
    }

    gtk_toggle_button_set_active(GTK_TOGGLE_BUTTON(app->chk_mic_audio), TRUE);
    while (gtk_events_pending()) gtk_main_iteration_do(FALSE);
    if (!gtk_widget_get_visible(app->mic_combo)) {
        fprintf(stderr, "[SelfTest] Mic combo should be visible when mic_audio is true\n");
        return 1;
    }
    gtk_toggle_button_set_active(GTK_TOGGLE_BUTTON(app->chk_mic_audio), FALSE);
    while (gtk_events_pending()) gtk_main_iteration_do(FALSE);
    if (gtk_widget_get_visible(app->mic_combo)) {
        fprintf(stderr, "[SelfTest] Mic combo should hide when mic_audio is toggled off\n");
        return 1;
    }
    gtk_label_set_text(GTK_LABEL(app->status_label), "Ready — exports standard H.264 + AAC .mp4 video.");
    while (gtk_events_pending()) gtk_main_iteration_do(FALSE);

    /* 3. Capture rendered GTK3 GdkWindow to PNG and verify non-black content */
    if (screenshot_path && screenshot_path[0]) {
        GdkWindow *gdk_win = gtk_widget_get_window(app->window);
        if (!gdk_win) {
            fprintf(stderr, "[SelfTest] Missing GdkWindow\n");
            return 1;
        }
        int w = gdk_window_get_width(gdk_win);
        int h = gdk_window_get_height(gdk_win);
        GdkPixbuf *pix = gdk_pixbuf_get_from_window(gdk_win, 0, 0, w, h);
        if (!pix || !verify_pixbuf_non_black(pix)) {
            if (pix) g_object_unref(pix);
            fprintf(stderr, "[SelfTest] Rendered GTK3 window pixbuf is empty or all-black\n");
            return 1;
        }
        ensure_parent_dir(screenshot_path);
        gdk_pixbuf_save(pix, screenshot_path, "png", NULL, NULL);
        g_object_unref(pix);
    }

    /* 4. Exercise interactive GTK3 region overlay: tiny drag hint, reversed valid drag, Esc & right-click cancel */
    {
        RegionOverlayCtx ov;
        region_overlay_init_window(&ov, false);
        gtk_widget_show_all(ov.win);
        for (int i = 0; i < 15; i++) {
            while (gtk_events_pending()) gtk_main_iteration_do(FALSE);
            g_usleep(5000);
        }

        /* 4a. Too-small drag (<16x16) stays open and sets min 16x16 hint */
        GdkEvent *tiny_p = gdk_event_new(GDK_BUTTON_PRESS);
        tiny_p->button.window = gtk_widget_get_window(ov.drawing);
        if (tiny_p->button.window) g_object_ref(tiny_p->button.window);
        tiny_p->button.button = 1;
        tiny_p->button.x = 100.0;
        tiny_p->button.y = 100.0;
        gtk_widget_event(ov.drawing, tiny_p);
        gdk_event_free(tiny_p);

        GdkEvent *tiny_r = gdk_event_new(GDK_BUTTON_RELEASE);
        tiny_r->button.window = gtk_widget_get_window(ov.drawing);
        if (tiny_r->button.window) g_object_ref(tiny_r->button.window);
        tiny_r->button.button = 1;
        tiny_r->button.x = 108.0;
        tiny_r->button.y = 108.0;
        gtk_widget_event(ov.drawing, tiny_r);
        gdk_event_free(tiny_r);

        if (ov.finished || ov.result.valid || strstr(ov.hint_msg, "min 16x16") == NULL) {
            fprintf(stderr, "[SelfTest] Overlay tiny drag did not trigger min 16x16 hint cleanly\n");
            region_overlay_cleanup(&ov);
            return 1;
        }

        /* 4b. Valid reversed drag produces normalized rectangle */
        GdkEvent *ev_press = gdk_event_new(GDK_BUTTON_PRESS);
        ev_press->button.window = gtk_widget_get_window(ov.drawing);
        if (ev_press->button.window) g_object_ref(ev_press->button.window);
        ev_press->button.button = 1;
        ev_press->button.x = 310.0;
        ev_press->button.y = 290.0;
        gtk_widget_event(ov.drawing, ev_press);
        gdk_event_free(ev_press);

        GdkEvent *ev_motion = gdk_event_new(GDK_MOTION_NOTIFY);
        ev_motion->motion.window = gtk_widget_get_window(ov.drawing);
        if (ev_motion->motion.window) g_object_ref(ev_motion->motion.window);
        ev_motion->motion.x = 110.0;
        ev_motion->motion.y = 90.0;
        gtk_widget_event(ov.drawing, ev_motion);
        gdk_event_free(ev_motion);

        while (gtk_events_pending()) gtk_main_iteration_do(FALSE);

        GdkEvent *ev_rel = gdk_event_new(GDK_BUTTON_RELEASE);
        ev_rel->button.window = gtk_widget_get_window(ov.drawing);
        if (ev_rel->button.window) g_object_ref(ev_rel->button.window);
        ev_rel->button.button = 1;
        ev_rel->button.x = 110.0;
        ev_rel->button.y = 90.0;
        gtk_widget_event(ov.drawing, ev_rel);
        gdk_event_free(ev_rel);

        if (!ov.result.valid ||
            ov.result.x != 110 * ov.scale ||
            ov.result.y != 90 * ov.scale ||
            ov.result.width != 200 * ov.scale ||
            ov.result.height != 200 * ov.scale) {
            fprintf(
                stderr,
                "[SelfTest] Overlay synthetic drag produced unexpected rect: valid=%d (%d,%d %dx%d)\n",
                ov.result.valid ? 1 : 0,
                ov.result.x,
                ov.result.y,
                ov.result.width,
                ov.result.height
            );
            region_overlay_cleanup(&ov);
            return 1;
        }

        /* 4c. Escape key cancels overlay */
        ov.finished = false;
        ov.canceled = false;
        GdkEvent *ev_esc = gdk_event_new(GDK_KEY_PRESS);
        ev_esc->key.window = gtk_widget_get_window(ov.win);
        if (ev_esc->key.window) g_object_ref(ev_esc->key.window);
        ev_esc->key.keyval = GDK_KEY_Escape;
        gtk_widget_event(ov.win, ev_esc);
        gdk_event_free(ev_esc);
        if (!ov.finished || !ov.canceled) {
            fprintf(stderr, "[SelfTest] Overlay Escape key did not cancel cleanly\n");
            region_overlay_cleanup(&ov);
            return 1;
        }

        /* 4d. Right-click cancels overlay */
        ov.finished = false;
        ov.canceled = false;
        GdkEvent *ev_rc = gdk_event_new(GDK_BUTTON_PRESS);
        ev_rc->button.window = gtk_widget_get_window(ov.drawing);
        if (ev_rc->button.window) g_object_ref(ev_rc->button.window);
        ev_rc->button.button = 3;
        ev_rc->button.x = 50.0;
        ev_rc->button.y = 50.0;
        gtk_widget_event(ov.drawing, ev_rc);
        gdk_event_free(ev_rc);
        if (!ov.finished || !ov.canceled) {
            fprintf(stderr, "[SelfTest] Overlay right-click did not cancel cleanly\n");
            region_overlay_cleanup(&ov);
            return 1;
        }

        region_overlay_cleanup(&ov);
    }

    /* 5. If running on X11 (e.g. Xvfb), record live full-screen MP4 AND cropped region MP4 */
    if (app->display_info.protocol == SR_PROTO_X11) {
        const char *xdisp = app->display_info.x11_display[0] ? app->display_info.x11_display : ":0";
        char test_mp4[256];
        snprintf(test_mp4, sizeof(test_mp4), "%s/screenrec-gtk-selftest-%u.mp4", g_get_tmp_dir(), (unsigned)getpid());
        unlink(test_mp4);

        SrCaptureConfig cfg_full = {
            .source          = SR_SOURCE_SCREEN,
            .system_audio    = false,
            .mic_audio       = false,
            .include_cursor  = true,
            .x11_display     = xdisp,
            .capture_x       = 0,
            .capture_y       = 0,
            .capture_width   = 640,
            .capture_height  = 480,
            .output_mp4_path = test_mp4,
        };
        if (!record_and_verify_x11_mp4(&cfg_full, "640x480")) {
            return 1;
        }

        char region_mp4[256];
        snprintf(region_mp4, sizeof(region_mp4), "%s/screenrec-gtk-region-%u.mp4", g_get_tmp_dir(), (unsigned)getpid());
        unlink(region_mp4);

        SrRegionRect r = { 100, 80, 320, 240, true };
        if (app->cli_test_region.valid) {
            r = app->cli_test_region;
        }
        char expected_res[32];
        snprintf(expected_res, sizeof(expected_res), "%dx%d", r.width, r.height);

        SrCaptureConfig cfg_reg = {
            .source          = SR_SOURCE_REGION,
            .system_audio    = false,
            .mic_audio       = false,
            .include_cursor  = true,
            .x11_display     = xdisp,
            .capture_x       = r.x,
            .capture_y       = r.y,
            .capture_width   = r.width,
            .capture_height  = r.height,
            .output_mp4_path = region_mp4,
        };
        if (!record_and_verify_x11_mp4(&cfg_reg, expected_res)) {
            return 1;
        }
    }

    gtk_widget_destroy(app->window);
    return 0;
}

int main(int argc, char **argv) {
    signal(SIGPIPE, SIG_IGN);

    bool cli_probe = false;
    const char *self_test_png = NULL;
    const char *cli_region_spec = NULL;

    for (int i = 1; i < argc; i++) {
        if (strcmp(argv[i], "--version") == 0 || strcmp(argv[i], "-v") == 0) {
            printf("ScreenRec %s (Native GTK3 C11)\n", SCREENREC_VERSION);
            return 0;
        }
        if (strcmp(argv[i], "--probe-json") == 0) {
            cli_probe = true;
        }
        if (strcmp(argv[i], "--gui-self-test") == 0 && i + 1 < argc) {
            self_test_png = argv[++i];
        }
        if (strcmp(argv[i], "--test-region") == 0 && i + 1 < argc) {
            cli_region_spec = argv[++i];
        }
    }
    if (!cli_region_spec || !cli_region_spec[0]) {
        cli_region_spec = getenv("SCREENREC_TEST_REGION");
    }

    ScreenRecApp app;
    memset(&app, 0, sizeof(app));
    app.ffmpeg_stdin_fd           = -1;
    app.ff_stderr_fd              = -1;
    app.gst_stderr_fd             = -1;
    app.active_portal.pipewire_fd = -1;
    app.source                    = SR_SOURCE_SCREEN;
    app.system_audio              = true;
    app.mic_audio                 = false;
    app.include_cursor            = true;

    sr_bootstrap_gui_environment(!cli_probe && !self_test_png, &app.display_info);

    if (cli_probe) {
        printf(
            "{\"version\":\"%s\",\"nativeGtk\":true,\"distro\":\"%s\",\"protocol\":\"%s\",\"hasXWayland\":%s,"
            "\"label\":\"%s\",\"backend\":\"%s\",\"detectedVia\":\"%s\","
            "\"waylandDisplay\":\"%s\",\"x11Display\":\"%s\"}\n",
            SCREENREC_VERSION,
            app.display_info.distro_name,
            app.display_info.protocol == SR_PROTO_WAYLAND
                ? "wayland"
                : (app.display_info.protocol == SR_PROTO_X11 ? "x11" : "headless"),
            app.display_info.has_xwayland ? "true" : "false",
            app.display_info.label,
            app.display_info.backend,
            app.display_info.detected_via,
            app.display_info.wayland_display,
            app.display_info.x11_display
        );
        return 0;
    }

    if (!gtk_init_check(&argc, &argv)) {
        fprintf(
            stderr,
            "[ScreenRec] Could not initialize GTK3 graphical display (protocol=%s, WAYLAND_DISPLAY=%s, DISPLAY=%s).\n",
            app.display_info.label,
            getenv("WAYLAND_DISPLAY") ? getenv("WAYLAND_DISPLAY") : "",
            getenv("DISPLAY") ? getenv("DISPLAY") : ""
        );
        return 1;
    }

    refine_display_with_gdk(&app.display_info);
    sr_probe_audio_devices(&app.audio_info);

    if (cli_region_spec && cli_region_spec[0]) {
        int max_w = 1280, max_h = 720;
        get_primary_screen_geometry(&max_w, &max_h);
        if (sr_parse_region_string(cli_region_spec, max_w, max_h, &app.cli_test_region)) {
            app.selected_region = app.cli_test_region;
        }
    }

    const char *cfg_root = g_get_user_config_dir();
    snprintf(
        app.shortcuts_path,
        sizeof(app.shortcuts_path),
        "%s/screenrec/shortcuts.conf",
        cfg_root ? cfg_root : "/tmp"
    );
    sr_shortcuts_load(app.shortcuts_path, &app.shortcuts);

    build_gtk_ui(&app);

    if (self_test_png) {
        return run_gui_self_test(&app, self_test_png);
    }

    gtk_widget_show_all(app.window);
    gtk_widget_hide(app.saved_box);
    update_ui_state(&app);

#ifdef GDK_WINDOWING_X11
    GdkDisplay *gdpy = gdk_display_get_default();
    if (gdpy && GDK_IS_X11_DISPLAY(gdpy)) {
        register_x11_global_hotkeys(&app);
        gdk_window_add_filter(gdk_get_default_root_window(), x11_root_event_filter, &app);
    }
#endif

    gtk_main();

    cancel_countdown(&app, false);
    cancel_finalize_watchdog(&app);
    remove_source_safe(&app.ff_stderr_watch_id);
    remove_source_safe(&app.gst_stderr_watch_id);
    if (app.ffmpeg_pid > 0) kill(app.ffmpeg_pid, SIGTERM);
    if (app.gst_pid > 0) kill(app.gst_pid, SIGTERM);
    stop_audio_keepalive(&app);
    sr_wayland_portal_close_screencast(&app.active_portal);
    close_fd_safe(&app.ff_stderr_fd);
    close_fd_safe(&app.gst_stderr_fd);
    if (app.temp_mp4_path[0]) {
        unlink(app.temp_mp4_path);
    }
    return 0;
}
