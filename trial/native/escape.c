// A program that detaches itself fully: forks, a session of its own, forks again,
// and, with "bare" as the first argument, starts the program with an empty environment.
#include <stdlib.h>
#include <string.h>
#include <unistd.h>
int main(int argc, char **argv) {
  int bare = argc > 2 && !strcmp(argv[1], "bare");
  if (fork()) _exit(0);
  setsid();
  if (fork()) _exit(0);
  close(0); close(1); close(2);
  char *none[] = { "PATH=/usr/bin:/bin", 0 };
  if (bare) execve(argv[2], argv + 2, none); else execvp(argv[1], argv + 1);
  _exit(127);
}
