// What Tab needs from the system to stop an agent, and Node cannot do:
//   tabproc relay SOCKET        become the agent: fetch its folder, command and environment
//                               from Tab over the socket, which is then its input and output.
//                               On macOS launchd runs this as a job of its own, so that everything
//                               below it carries the job's coalition, which no fork can leave.
//                               On Linux it stays as a parent that takes in every orphan.
//   tabproc wait PID START      returns when this process has gone
//   tabproc list                every process of this person, one per line, tab-separated:
//                               pid ppid pgid start group agent-mark command
//                               group: the coalition on macOS, 0 on Linux
//   tabproc signal SIG PID START [PID START]...   signal exactly these processes
// The mark is the value of TAB_AGENT_MARK in the environment a process started with.
#define _GNU_SOURCE
#include <errno.h>
#include <signal.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <sys/un.h>
#include <unistd.h>
#define MARK "TAB_AGENT_MARK="
// For tests: act as if a private call were gone. TABPROC_WITHOUT=coalition,version
static int without(const char *what) { const char *w = getenv("TABPROC_WITHOUT"); return w && strstr(w, what); }
static void clean(char *s) { for (; *s; s++) if ((unsigned char)*s < 32) *s = ' '; }

#ifdef __APPLE__
#include <bsm/audit.h>
#include <libproc.h>
#include <sys/sysctl.h>
#include <sys/event.h>
struct unique { uint8_t uuid[16]; uint64_t id, parent; int32_t version, original_parent_version; uint64_t r2, r3; };
#define UNIQUE_FLAVOR 17
struct coalition { uint64_t resource, jetsam, r1, r2, r3; };
#define COALITION_FLAVOR 20

static int become(char **argv) { execvp(argv[0], argv); perror(argv[0]); return 127; }
static int info(pid_t pid, struct proc_bsdinfo *b) { return proc_pidinfo(pid, PROC_PIDTBSDINFO, 0, b, sizeof *b) == sizeof *b; }
static unsigned long long started(struct proc_bsdinfo *b) { return b->pbi_start_tvsec * 1000000ull + b->pbi_start_tvusec; }

static int list(void) {
  static pid_t pids[65536]; static char args[1 << 20];
  int n = proc_listpids(PROC_UID_ONLY, getuid(), pids, sizeof pids) / (int)sizeof(pid_t);
  for (int i = 0; i < n; i++) {
    struct proc_bsdinfo b;
    if (!pids[i] || !info(pids[i], &b) || b.pbi_status == 5 /* zombie */) continue;
    char command[400] = "", mark[100] = "";
    int mib[3] = { CTL_KERN, KERN_PROCARGS2, pids[i] }; size_t size = sizeof args - 1;
    if (!sysctl(mib, 3, args, &size, NULL, 0) && size > sizeof(int)) {
      args[size] = 0;
      int argc = *(int *)args; char *p = args + sizeof(int), *end = args + size;
      p += strlen(p); while (p < end && !*p) p++;
      for (int k = 0; k < argc && p < end; k++, p += strlen(p) + 1) { if (k) strlcat(command, " ", sizeof command); strlcat(command, p, sizeof command); }
      for (; p < end && *p; p += strlen(p) + 1) if (!strncmp(p, MARK, sizeof MARK - 1)) strlcpy(mark, p + sizeof MARK - 1, sizeof mark);
    }
    if (!*command) strlcpy(command, b.pbi_name, sizeof command);
    clean(command); clean(mark);
    struct coalition co = {0}; if (without("coalition") || proc_pidinfo(pids[i], COALITION_FLAVOR, 0, &co, sizeof co) <= 0) co.resource = 0;
    printf("%d\t%d\t%d\t%llu\t%llu\t%s\t%s\n", pids[i], b.pbi_ppid, b.pbi_pgid, started(&b), co.resource, mark, command);
  }
  return 0;
}
// The kernel compares the version of the id too, so a process that took the id
// between our look and the signal is not hit.
static int hit(pid_t pid, unsigned long long start, int sig) {
  struct unique u; struct proc_bsdinfo b;
  int known = !without("version") && proc_pidinfo(pid, UNIQUE_FLAVOR, 0, &u, sizeof u) == sizeof u;
  if (!info(pid, &b) || started(&b) != start) return ESRCH;
  // Without the version only the moment between the look and the signal is open.
  if (!known) return kill(pid, sig) ? errno : 0;
  audit_token_t t = {{0}}; t.val[5] = pid; t.val[7] = u.version;
  int e = proc_signal_with_audittoken(&t, sig);
  return e < 0 ? errno : e;
}
static int gone(pid_t pid, unsigned long long start) {
  int q = kqueue(); struct kevent k; EV_SET(&k, pid, EVFILT_PROC, EV_ADD, NOTE_EXIT, 0, 0);
  if (kevent(q, &k, 1, NULL, 0, NULL)) return 0;
  struct proc_bsdinfo b; if (!info(pid, &b) || started(&b) != start) return 0;
  kevent(q, NULL, 0, &k, 1, NULL); return 0;
}
#else
#include <ctype.h>
#include <dirent.h>
#include <fcntl.h>
#include <sys/prctl.h>
#include <sys/stat.h>
#include <sys/syscall.h>
#include <sys/wait.h>
static pid_t child;
static void pass(int sig) { if (child > 0) kill(child, sig); }
// Stays as the agent's parent, and takes in every orphan below it, so that
// nothing leaves the tree by forking twice.
static int become(char **argv) {
  prctl(PR_SET_CHILD_SUBREAPER, 1);
  for (int s = 1; s < 32; s++) if (s == SIGTERM || s == SIGINT || s == SIGHUP) signal(s, pass);
  if (!(child = fork())) { for (int s = 1; s < 32; s++) if (s == SIGTERM || s == SIGINT || s == SIGHUP) signal(s, SIG_DFL); execvp(argv[0], argv); perror(argv[0]); _exit(127); }
  close(0); close(1);
  int status, code = 0; pid_t p;
  while ((p = wait(&status)) > 0 || errno == EINTR) if (p == child) { code = WIFEXITED(status) ? WEXITSTATUS(status) : 128 + WTERMSIG(status); child = 0; }
  return code;   // only once the last of its orphans has gone
}
static int stat_of(const char *pid, int *ppid, int *pgid, unsigned long long *start) {
  char path[64], buf[1024], state; snprintf(path, sizeof path, "/proc/%s/stat", pid);
  FILE *f = fopen(path, "r"); if (!f) return 0;
  size_t n = fread(buf, 1, sizeof buf - 1, f); fclose(f); buf[n] = 0;
  char *p = strrchr(buf, ')'); if (!p) return 0;
  return sscanf(p + 2, "%c %d %d %*d %*d %*d %*u %*u %*u %*u %*u %*u %*u %*d %*d %*d %*d %*d %*d %llu", &state, ppid, pgid, start) == 4 && state != 'Z';
}
static int list(void) {
  DIR *d = opendir("/proc"); struct dirent *e; static char buf[1 << 20];
  while (d && (e = readdir(d))) {
    if (!isdigit(e->d_name[0])) continue;
    char path[300], command[400] = "", mark[100] = ""; struct stat s; int ppid, pgid; unsigned long long start;
    snprintf(path, sizeof path, "/proc/%s", e->d_name);
    if (stat(path, &s) || s.st_uid != getuid() || !stat_of(e->d_name, &ppid, &pgid, &start)) continue;
    snprintf(path, sizeof path, "/proc/%s/cmdline", e->d_name); int f = open(path, O_RDONLY); ssize_t n = f < 0 ? 0 : read(f, command, sizeof command - 1); if (f >= 0) close(f);
    for (ssize_t i = 0; i + 1 < n; i++) if (!command[i]) command[i] = ' ';
    snprintf(path, sizeof path, "/proc/%s/environ", e->d_name); f = open(path, O_RDONLY); n = f < 0 ? 0 : read(f, buf, sizeof buf - 1); if (f >= 0) close(f);
    if (n > 0) { buf[n] = 0; for (char *p = buf; p < buf + n; p += strlen(p) + 1) if (!strncmp(p, MARK, sizeof MARK - 1)) snprintf(mark, sizeof mark, "%s", p + sizeof MARK - 1); }
    clean(command); clean(mark);
    printf("%s\t%d\t%d\t%llu\t0\t%s\t%s\n", e->d_name, ppid, pgid, start, mark, command);
  }
  return 0;
}
static int hit(pid_t pid, unsigned long long start, int sig) {
  int fd = syscall(SYS_pidfd_open, pid, 0); if (fd < 0) return errno;
  char name[20]; int a, b, e = 0; unsigned long long now; snprintf(name, sizeof name, "%d", pid);
  if (!stat_of(name, &a, &b, &now) || now != start) e = ESRCH;
  else if (syscall(SYS_pidfd_send_signal, fd, sig, NULL, 0)) e = errno;
  close(fd); return e;
}
static int gone(pid_t pid, unsigned long long start) {
  char name[20]; int a, b; unsigned long long now; snprintf(name, sizeof name, "%d", pid);
  while (stat_of(name, &a, &b, &now) && now == start) usleep(50000);
  return 0;
}
#endif

static int dial(const char *path, char kind) {
  int fd = socket(AF_UNIX, SOCK_STREAM, 0); struct sockaddr_un a = { .sun_family = AF_UNIX };
  if (strlen(path) >= sizeof a.sun_path) return -1;
  strcpy(a.sun_path, path);
  if (connect(fd, (struct sockaddr *)&a, sizeof a)) return -1;
  dprintf(fd, "%c%d\n", kind, getpid());
  return fd;
}
// What Tab sends: a length of four bytes, then strings that each end in a zero:
// the folder, the number of arguments, the arguments, the environment.
static int relay(const char *path) {
  int err = dial(path, 'E'), io = dial(path, 'I'); uint32_t n = 0, got = 0;
  if (err < 0 || io < 0) return 1;
  if (recv(io, &n, 4, MSG_WAITALL) != 4 || n > 1 << 22) return 1;
  char *all = malloc(n + 1); all[n] = 0;
  while (got < n) { ssize_t r = recv(io, all + got, n - got, 0); if (r <= 0) return 1; got += r; }
  char **item = calloc(n + 2, sizeof *item), *p = all; int k = 0;
  while (p < all + n) { item[k++] = p; p += strlen(p) + 1; }
  if (k < 3 || chdir(item[0])) return 1;
  int argc = atoi(item[1]); char **argv = calloc(argc + 1, sizeof *argv);
  for (int i = 0; i < argc; i++) argv[i] = item[2 + i];
  extern char **environ; environ = item + 2 + argc;
  dup2(io, 0); dup2(io, 1); dup2(err, 2); close(io); close(err);
  return become(argv);
}

int main(int argc, char **argv) {
  if (argc == 3 && !strcmp(argv[1], "relay")) return relay(argv[2]);
  if (argc == 4 && !strcmp(argv[1], "wait")) return gone(atoi(argv[2]), strtoull(argv[3], NULL, 10));
  if (argc == 2 && !strcmp(argv[1], "list")) return list();
  if (argc > 4 && !strcmp(argv[1], "signal")) {
    for (int i = 3; i + 1 < argc; i += 2) {
      pid_t pid = atoi(argv[i]);
      if (pid <= 1 || pid == getpid()) continue;
      int e = hit(pid, strtoull(argv[i + 1], NULL, 10), atoi(argv[2]));
      printf("%d\t%s\n", pid, e ? strerror(e) : "sent");
    }
    return 0;
  }
  fprintf(stderr, "tabproc relay SOCKET | wait PID START | list | signal SIG PID START...\n");
  return 2;
}
