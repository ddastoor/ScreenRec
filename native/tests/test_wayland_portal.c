#define _DEFAULT_SOURCE
#define _POSIX_C_SOURCE 200809L

#include "../src/core.h"
#include "../src/wayland_portal.h"

#include <X11/Xatom.h>
#include <X11/Xlib.h>
#include <assert.h>
#include <dirent.h>
#include <errno.h>
#include <fcntl.h>
#include <gio/gio.h>
#include <gio/gunixfdlist.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <unistd.h>

static GMainLoop *g_server_loop = NULL;

static void on_sigterm(int sig) {
    (void)sig;
    if (g_server_loop && g_main_loop_is_running(g_server_loop)) {
        g_main_loop_quit(g_server_loop);
    }
}

typedef struct {
    FILE     *log_fp;
    bool      cancel_start;
    uint32_t  last_types;
} MockPortalState;

typedef struct {
    GDBusConnection *conn;
    char            *sender;
    char            *req_path;
    uint32_t         code;
    GVariant        *results;
} PendingResponse;

static void append_log(FILE *fp, const char *line) {
    if (!fp || !line) return;
    fputs(line, fp);
    fputc('\n', fp);
    fflush(fp);
}

static void build_req_path(const char *sender, const char *token, char *out, size_t out_sz) {
    char sanitized[128] = {0};
    size_t j = 0;
    if (sender) {
        for (size_t i = 0; sender[i] != '\0' && j + 1 < sizeof(sanitized); i++) {
            if (sender[i] == ':') continue;
            sanitized[j++] = (sender[i] == '.') ? '_' : sender[i];
        }
    }
    snprintf(out, out_sz, "/org/freedesktop/portal/desktop/request/%s/%s", sanitized, token);
}

static gboolean emit_portal_response_cb(gpointer data) {
    PendingResponse *pr = (PendingResponse *)data;
    g_dbus_connection_emit_signal(
        pr->conn,
        pr->sender,
        pr->req_path,
        "org.freedesktop.portal.Request",
        "Response",
        g_variant_new("(u@a{sv})", pr->code, pr->results),
        NULL
    );
    g_object_unref(pr->conn);
    g_free(pr->sender);
    g_free(pr->req_path);
    g_free(pr);
    return G_SOURCE_REMOVE;
}

static void schedule_response(
    GDBusConnection *conn,
    const char      *sender,
    const char      *req_path,
    uint32_t         code,
    GVariant        *results
) {
    PendingResponse *pr = g_new0(PendingResponse, 1);
    pr->conn     = g_object_ref(conn);
    pr->sender   = g_strdup(sender);
    pr->req_path = g_strdup(req_path);
    pr->code     = code;
    pr->results  = results; /* floating or consumed by g_variant_new */
    g_timeout_add(10, emit_portal_response_cb, pr);
}

static const gchar PORTAL_XML[] =
    "<node>"
    "  <interface name='org.freedesktop.portal.ScreenCast'>"
    "    <method name='CreateSession'>"
    "      <arg type='a{sv}' name='options' direction='in'/>"
    "      <arg type='o' name='handle' direction='out'/>"
    "    </method>"
    "    <method name='SelectSources'>"
    "      <arg type='o' name='session_handle' direction='in'/>"
    "      <arg type='a{sv}' name='options' direction='in'/>"
    "      <arg type='o' name='handle' direction='out'/>"
    "    </method>"
    "    <method name='Start'>"
    "      <arg type='o' name='session_handle' direction='in'/>"
    "      <arg type='s' name='parent_window' direction='in'/>"
    "      <arg type='a{sv}' name='options' direction='in'/>"
    "      <arg type='o' name='handle' direction='out'/>"
    "    </method>"
    "    <method name='OpenPipeWireRemote'>"
    "      <arg type='o' name='session_handle' direction='in'/>"
    "      <arg type='a{sv}' name='options' direction='in'/>"
    "      <arg type='h' name='fd' direction='out'/>"
    "    </method>"
    "  </interface>"
    "</node>";

static const gchar SESSION_XML[] =
    "<node>"
    "  <interface name='org.freedesktop.portal.Session'>"
    "    <method name='Close'/>"
    "  </interface>"
    "</node>";

static void portal_method_call(
    GDBusConnection       *conn,
    const gchar           *sender,
    const gchar           *object_path,
    const gchar           *interface_name,
    const gchar           *method_name,
    GVariant              *parameters,
    GDBusMethodInvocation *invocation,
    gpointer               user_data
) {
    (void)object_path;
    (void)interface_name;
    MockPortalState *st = (MockPortalState *)user_data;

    if (strcmp(method_name, "CreateSession") == 0) {
        GVariant *opts = NULL;
        g_variant_get(parameters, "(@a{sv})", &opts);
        const gchar *tok = "tok1";
        if (opts) g_variant_lookup(opts, "handle_token", "&s", &tok);
        char req_path[256];
        build_req_path(sender, tok, req_path, sizeof(req_path));
        append_log(st->log_fp, "CreateSession");

        GVariantBuilder res_b;
        g_variant_builder_init(&res_b, G_VARIANT_TYPE_VARDICT);
        g_variant_builder_add(
            &res_b, "{sv}", "session_handle", g_variant_new_string("/org/freedesktop/portal/desktop/session/sr_mock_1")
        );
        g_dbus_method_invocation_return_value(invocation, g_variant_new("(o)", req_path));
        schedule_response(conn, sender, req_path, 0, g_variant_builder_end(&res_b));
        if (opts) g_variant_unref(opts);
        return;
    }

    if (strcmp(method_name, "SelectSources") == 0) {
        const gchar *sess = NULL;
        GVariant *opts = NULL;
        g_variant_get(parameters, "(&o@a{sv})", &sess, &opts);
        const gchar *tok = "tok2";
        guint32 types = 0, cursor_mode = 0;
        if (opts) {
            g_variant_lookup(opts, "handle_token", "&s", &tok);
            g_variant_lookup(opts, "types", "u", &types);
            g_variant_lookup(opts, "cursor_mode", "u", &cursor_mode);
        }
        st->last_types = types;
        char line[128];
        snprintf(line, sizeof(line), "SelectSources types=%u cursor_mode=%u", (unsigned)types, (unsigned)cursor_mode);
        append_log(st->log_fp, line);

        char req_path[256];
        build_req_path(sender, tok, req_path, sizeof(req_path));
        GVariantBuilder res_b;
        g_variant_builder_init(&res_b, G_VARIANT_TYPE_VARDICT);
        g_dbus_method_invocation_return_value(invocation, g_variant_new("(o)", req_path));
        schedule_response(conn, sender, req_path, 0, g_variant_builder_end(&res_b));
        if (opts) g_variant_unref(opts);
        return;
    }

    if (strcmp(method_name, "Start") == 0) {
        const gchar *sess = NULL, *parent = NULL;
        GVariant *opts = NULL;
        g_variant_get(parameters, "(&o&s@a{sv})", &sess, &parent, &opts);
        const gchar *tok = "tok3";
        if (opts) g_variant_lookup(opts, "handle_token", "&s", &tok);
        char req_path[256];
        build_req_path(sender, tok, req_path, sizeof(req_path));

        GVariantBuilder res_b;
        g_variant_builder_init(&res_b, G_VARIANT_TYPE_VARDICT);
        if (st->cancel_start) {
            append_log(st->log_fp, "Start canceled");
            g_dbus_method_invocation_return_value(invocation, g_variant_new("(o)", req_path));
            schedule_response(conn, sender, req_path, 1, g_variant_builder_end(&res_b));
        } else {
            append_log(st->log_fp, "Start ok");
            GVariantBuilder props_b;
            g_variant_builder_init(&props_b, G_VARIANT_TYPE_VARDICT);
            g_variant_builder_add(&props_b, "{sv}", "size", g_variant_new("(ii)", (gint32)1920, (gint32)1080));
            g_variant_builder_add(&props_b, "{sv}", "source_type", g_variant_new_uint32(st->last_types));

            GVariantBuilder streams_b;
            g_variant_builder_init(&streams_b, G_VARIANT_TYPE("a(ua{sv})"));
            g_variant_builder_add(&streams_b, "(u@a{sv})", (guint32)777u, g_variant_builder_end(&props_b));
            g_variant_builder_add(&res_b, "{sv}", "streams", g_variant_builder_end(&streams_b));

            g_dbus_method_invocation_return_value(invocation, g_variant_new("(o)", req_path));
            schedule_response(conn, sender, req_path, 0, g_variant_builder_end(&res_b));
        }
        if (opts) g_variant_unref(opts);
        return;
    }

    if (strcmp(method_name, "OpenPipeWireRemote") == 0) {
        int pfd[2] = { -1, -1 };
        assert(pipe(pfd) == 0);
        ssize_t nw = write(pfd[1], "PW", 2);
        (void)nw;
        close(pfd[1]);

        GUnixFDList *fd_list = g_unix_fd_list_new();
        GError *err = NULL;
        gint idx = g_unix_fd_list_append(fd_list, pfd[0], &err);
        close(pfd[0]);
        assert(idx >= 0 && err == NULL);

        append_log(st->log_fp, "OpenPipeWireRemote");
        g_dbus_method_invocation_return_value_with_unix_fd_list(
            invocation, g_variant_new("(h)", idx), fd_list
        );
        g_object_unref(fd_list);
        return;
    }

    g_dbus_method_invocation_return_error(
        invocation, G_DBUS_ERROR, G_DBUS_ERROR_UNKNOWN_METHOD, "Unknown %s", method_name
    );
}

static void session_method_call(
    GDBusConnection       *conn,
    const gchar           *sender,
    const gchar           *object_path,
    const gchar           *interface_name,
    const gchar           *method_name,
    GVariant              *parameters,
    GDBusMethodInvocation *invocation,
    gpointer               user_data
) {
    (void)conn;
    (void)sender;
    (void)object_path;
    (void)interface_name;
    (void)parameters;
    MockPortalState *st = (MockPortalState *)user_data;
    if (strcmp(method_name, "Close") == 0) {
        append_log(st->log_fp, "Session.Close");
        g_dbus_method_invocation_return_value(invocation, NULL);
        return;
    }
    g_dbus_method_invocation_return_error(
        invocation, G_DBUS_ERROR, G_DBUS_ERROR_UNKNOWN_METHOD, "Unknown %s", method_name
    );
}

static const gchar SNI_WATCHER_XML[] =
    "<node>"
    "  <interface name='org.kde.StatusNotifierWatcher'>"
    "    <method name='RegisterStatusNotifierItem'>"
    "      <arg type='s' name='service' direction='in'/>"
    "    </method>"
    "  </interface>"
    "</node>";

static void sni_watcher_method_call(
    GDBusConnection       *conn,
    const gchar           *sender,
    const gchar           *object_path,
    const gchar           *interface_name,
    const gchar           *method_name,
    GVariant              *parameters,
    GDBusMethodInvocation *invocation,
    gpointer               user_data
) {
    (void)conn;
    (void)sender;
    (void)object_path;
    (void)interface_name;
    FILE *log_fp = (FILE *)user_data;
    if (strcmp(method_name, "RegisterStatusNotifierItem") == 0) {
        const gchar *svc = NULL;
        g_variant_get(parameters, "(&s)", &svc);
        char line[256];
        snprintf(line, sizeof(line), "RegisterStatusNotifierItem %s", svc ? svc : "");
        append_log(log_fp, line);
        g_dbus_method_invocation_return_value(invocation, NULL);
        return;
    }
    g_dbus_method_invocation_return_error(
        invocation, G_DBUS_ERROR, G_DBUS_ERROR_UNKNOWN_METHOD, "Unknown %s", method_name
    );
}

static void on_name_acquired(GDBusConnection *conn, const gchar *name, gpointer user_data) {
    (void)conn;
    (void)name;
    (void)user_data;
    printf("READY\n");
    fflush(stdout);
}

static int run_mock_portal(const char *log_path, bool cancel_start) {
    signal(SIGTERM, on_sigterm);
    signal(SIGINT, on_sigterm);

    MockPortalState st = {
        .log_fp       = fopen(log_path, "w"),
        .cancel_start = cancel_start,
        .last_types   = 1,
    };
    assert(st.log_fp != NULL);

    GError *err = NULL;
    GDBusConnection *conn = g_bus_get_sync(G_BUS_TYPE_SESSION, NULL, &err);
    assert(conn != NULL && err == NULL);

    GDBusNodeInfo *p_node = g_dbus_node_info_new_for_xml(PORTAL_XML, NULL);
    GDBusNodeInfo *s_node = g_dbus_node_info_new_for_xml(SESSION_XML, NULL);
    static const GDBusInterfaceVTable p_vt = { portal_method_call, NULL, NULL, { 0 } };
    static const GDBusInterfaceVTable s_vt = { session_method_call, NULL, NULL, { 0 } };

    guint r1 = g_dbus_connection_register_object(
        conn, "/org/freedesktop/portal/desktop", p_node->interfaces[0], &p_vt, &st, NULL, &err
    );
    assert(r1 > 0 && err == NULL);
    guint r2 = g_dbus_connection_register_object(
        conn, "/org/freedesktop/portal/desktop/session/sr_mock_1", s_node->interfaces[0], &s_vt, &st, NULL, &err
    );
    assert(r2 > 0 && err == NULL);

    guint own = g_bus_own_name_on_connection(
        conn, "org.freedesktop.portal.Desktop", G_BUS_NAME_OWNER_FLAGS_NONE, on_name_acquired, NULL, NULL, NULL
    );

    g_server_loop = g_main_loop_new(NULL, FALSE);
    g_main_loop_run(g_server_loop);

    g_bus_unown_name(own);
    g_dbus_connection_unregister_object(conn, r1);
    g_dbus_connection_unregister_object(conn, r2);
    g_dbus_node_info_unref(p_node);
    g_dbus_node_info_unref(s_node);
    g_object_unref(conn);
    g_main_loop_unref(g_server_loop);
    fclose(st.log_fp);
    return 0;
}

static int run_mock_sni_watcher(const char *log_path) {
    signal(SIGTERM, on_sigterm);
    signal(SIGINT, on_sigterm);

    FILE *log_fp = fopen(log_path, "w");
    assert(log_fp != NULL);

    GError *err = NULL;
    GDBusConnection *conn = g_bus_get_sync(G_BUS_TYPE_SESSION, NULL, &err);
    assert(conn != NULL && err == NULL);

    GDBusNodeInfo *w_node = g_dbus_node_info_new_for_xml(SNI_WATCHER_XML, NULL);
    static const GDBusInterfaceVTable w_vt = { sni_watcher_method_call, NULL, NULL, { 0 } };

    guint reg = g_dbus_connection_register_object(
        conn, "/StatusNotifierWatcher", w_node->interfaces[0], &w_vt, log_fp, NULL, &err
    );
    assert(reg > 0 && err == NULL);

    guint own = g_bus_own_name_on_connection(
        conn, "org.kde.StatusNotifierWatcher", G_BUS_NAME_OWNER_FLAGS_NONE, on_name_acquired, NULL, NULL, NULL
    );

    g_server_loop = g_main_loop_new(NULL, FALSE);
    g_main_loop_run(g_server_loop);

    g_bus_unown_name(own);
    g_dbus_connection_unregister_object(conn, reg);
    g_dbus_node_info_unref(w_node);
    g_object_unref(conn);
    g_main_loop_unref(g_server_loop);
    fclose(log_fp);
    return 0;
}

static int count_open_fds_for_inode(dev_t dev, ino_t ino) {
    DIR *dir = opendir("/proc/self/fd");
    if (!dir) return -1;
    int dir_fd = dirfd(dir);
    int matches = 0;
    struct dirent *de;
    while ((de = readdir(dir)) != NULL) {
        if (de->d_name[0] < '0' || de->d_name[0] > '9') continue;
        int fd = atoi(de->d_name);
        if (fd == dir_fd) continue;
        struct stat st;
        if (fstat(fd, &st) == 0 && st.st_dev == dev && st.st_ino == ino) {
            matches++;
        }
    }
    closedir(dir);
    return matches;
}

static int run_portal_tests(void) {
    SrWaylandPortalStream s1;
    assert(sr_wayland_portal_open_screencast(SR_SOURCE_SCREEN, true, &s1) == true);
    assert(s1.pipewire_fd >= 0);
    assert(s1.node_id == 777);
    assert(s1.stream_width == 1920);
    assert(s1.stream_height == 1080);
    assert(s1.stream_source_type == 1);
    assert(strcmp(s1.session_handle, "/org/freedesktop/portal/desktop/session/sr_mock_1") == 0);

    char pw[4] = {0};
    ssize_t nr = read(s1.pipewire_fd, pw, 2);
    assert(nr == 2 && strcmp(pw, "PW") == 0);

    struct stat pw_stat;
    assert(fstat(s1.pipewire_fd, &pw_stat) == 0);
    int pre_matches = count_open_fds_for_inode(pw_stat.st_dev, pw_stat.st_ino);
    assert(pre_matches == 1);

    int saved_fd = s1.pipewire_fd;
    sr_wayland_portal_close_screencast(&s1);
    assert(s1.pipewire_fd == -1);
    int post_matches = count_open_fds_for_inode(pw_stat.st_dev, pw_stat.st_ino);
    if (post_matches >= 0) {
        assert(post_matches == 0);
    } else {
        struct stat after_stat;
        assert(fstat(saved_fd, &after_stat) == -1 ||
               after_stat.st_dev != pw_stat.st_dev ||
               after_stat.st_ino != pw_stat.st_ino);
    }
    assert(s1.node_id == 0);
    assert(s1.stream_width == 0);
    assert(s1.stream_height == 0);
    assert(s1.stream_source_type == 0);
    assert(s1.session_handle[0] == '\0');

    /* Calling close twice is a safe no-op */
    sr_wayland_portal_close_screencast(&s1);
    sr_wayland_portal_close_screencast(NULL);

    SrWaylandPortalStream s2;
    assert(sr_wayland_portal_open_screencast(SR_SOURCE_WINDOW, false, &s2) == true);
    assert(s2.pipewire_fd >= 0 && s2.node_id == 777 && s2.stream_source_type == 2);
    sr_wayland_portal_close_screencast(&s2);

    SrWaylandPortalStream s3;
    assert(sr_wayland_portal_open_screencast(SR_SOURCE_BROWSER, true, &s3) == true);
    assert(s3.pipewire_fd >= 0 && s3.node_id == 777 && s3.stream_source_type == 2);
    sr_wayland_portal_close_screencast(&s3);

    SrWaylandPortalStream s4;
    assert(sr_wayland_portal_open_screencast(SR_SOURCE_REGION, true, &s4) == true);
    assert(s4.pipewire_fd >= 0 && s4.node_id == 777 && s4.stream_source_type == 1);
    sr_wayland_portal_close_screencast(&s4);

    assert(sr_wayland_portal_open_screencast(SR_SOURCE_SCREEN, true, NULL) == false);
    printf("[OK] Wayland ScreenCast portal open/reuse/close D-Bus integration tests passed.\n");
    return 0;
}

static int run_portal_cancel_test(void) {
    SrWaylandPortalStream s;
    assert(sr_wayland_portal_open_screencast(SR_SOURCE_SCREEN, true, &s) == false);
    assert(s.pipewire_fd == -1);
    assert(s.node_id == 0);
    assert(s.error_message[0] != '\0');
    printf("[OK] Wayland ScreenCast portal cancelation test passed.\n");
    return 0;
}

static int run_no_dbus_test(void) {
    setenv("DBUS_SESSION_BUS_ADDRESS", "unix:path=/tmp/screenrec-nonexistent-dbus.sock", 1);
    SrWaylandPortalStream s;
    assert(sr_wayland_portal_open_screencast(SR_SOURCE_SCREEN, true, &s) == false);
    assert(s.pipewire_fd == -1);
    assert(s.error_message[0] != '\0');
    printf("[OK] Wayland ScreenCast missing-D-Bus error test passed.\n");
    return 0;
}

static int run_x11_window_probe(const char *display_name, const char *win_title) {
    Display *dpy = XOpenDisplay(display_name);
    assert(dpy != NULL);
    Window root = DefaultRootWindow(dpy);
    Window win = XCreateSimpleWindow(dpy, root, 60, 50, 321, 241, 0, 0, 0);
    XStoreName(dpy, win, win_title);
    XMapWindow(dpy, win);
    Atom net_client_list = XInternAtom(dpy, "_NET_CLIENT_LIST", False);
    XChangeProperty(
        dpy, root, net_client_list, XA_WINDOW, 32, PropModeReplace, (const unsigned char *)&win, 1
    );
    XFlush(dpy);
    XSync(dpy, False);
    usleep(50000);

    SrWindowEntry entries[64];
    int count = sr_list_x11_windows(display_name, entries, 64);
    bool found = false;
    for (int i = 0; i < count; i++) {
        if (entries[i].window_id == (unsigned long)win) {
            found = true;
            assert(strcmp(entries[i].title, win_title) == 0);
            assert(entries[i].width == 320);
            assert(entries[i].height == 240);
            assert(entries[i].is_browser == true);
        }
    }
    assert(found == true);

    char cmd[256];
    snprintf(cmd, sizeof(cmd), "xwininfo -id 0x%lx -display '%s' 2>/dev/null", (unsigned long)win, display_name);
    FILE *fp = popen(cmd, "r");
    assert(fp != NULL);
    char raw[4096];
    size_t total = 0;
    while (total + 1 < sizeof(raw)) {
        size_t n = fread(raw + total, 1, sizeof(raw) - 1 - total, fp);
        if (n == 0) break;
        total += n;
    }
    raw[total] = '\0';
    assert(pclose(fp) == 0);

    SrWindowEntry parsed;
    assert(sr_parse_xwininfo_output(raw, &parsed) == true);
    assert(parsed.window_id == (unsigned long)win);
    assert(strcmp(parsed.title, win_title) == 0);
    assert(parsed.width == 320 && parsed.height == 240);
    assert(parsed.is_browser == true);

    XDeleteProperty(dpy, root, net_client_list);
    XDestroyWindow(dpy, win);
    XCloseDisplay(dpy);
    printf("[OK] Real X11 window listing + xwininfo parsing probe passed.\n");
    return 0;
}

int main(int argc, char **argv) {
    if (argc >= 3 && strcmp(argv[1], "--mock-portal") == 0) {
        bool cancel_start = (argc >= 4 && strcmp(argv[3], "--cancel-start") == 0);
        return run_mock_portal(argv[2], cancel_start);
    }
    if (argc >= 3 && strcmp(argv[1], "--mock-sni-watcher") == 0) {
        return run_mock_sni_watcher(argv[2]);
    }
    if (argc >= 2 && strcmp(argv[1], "--run-tests") == 0) {
        return run_portal_tests();
    }
    if (argc >= 2 && strcmp(argv[1], "--run-cancel-test") == 0) {
        return run_portal_cancel_test();
    }
    if (argc >= 2 && strcmp(argv[1], "--run-no-dbus-test") == 0) {
        return run_no_dbus_test();
    }
    if (argc >= 4 && strcmp(argv[1], "--run-x11-window-probe") == 0) {
        return run_x11_window_probe(argv[2], argv[3]);
    }
    fprintf(stderr, "Usage: %s --mock-portal|--mock-sni-watcher|--run-tests|--run-cancel-test|--run-no-dbus-test|--run-x11-window-probe\n", argv[0]);
    return 2;
}
