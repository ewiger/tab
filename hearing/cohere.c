// Writes down speech with Cohere Transcribe, one piece after another, so that
// the model is loaded once:
//
//   cohere MODEL.gguf
//
// In: for each piece a count (32 bits) and that many samples (16 bits, 16 kHz,
// one channel). Out: for each piece one line, "STATUS MILLISECONDS TEXT". It
// touches no file but the model, and keeps no sound after a piece is written.
#include "transcribe.h"

#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <time.h>

static void quiet(transcribe_log_level level, const char * text, void * data) {
    (void) data;
    if (level == TRANSCRIBE_LOG_LEVEL_ERROR) fputs(text, stderr);
}

static double now_ms(void) {
    struct timespec t;
    clock_gettime(CLOCK_MONOTONIC, &t);
    return t.tv_sec * 1000.0 + t.tv_nsec / 1e6;
}

int main(int argc, char ** argv) {
    if (argc != 2) return 2;
    transcribe_log_set(quiet, NULL);
    struct transcribe_session * session = NULL;
    transcribe_status s = transcribe_open(argv[1], NULL, NULL, &session);
    if (s != TRANSCRIBE_OK) {
        fprintf(stderr, "the model does not open: %s\n", transcribe_status_string(s));
        return 1;
    }
    struct transcribe_run_params how;
    transcribe_run_params_init(&how);
    how.language   = "en";
    how.timestamps = TRANSCRIBE_TIMESTAMPS_NONE;
    puts("ready");
    fflush(stdout);

    uint32_t n;
    while (fread(&n, sizeof n, 1, stdin) == 1) {
        if (n == 0 || n > 16000u * 60 * 10) return 3;
        int16_t * in  = malloc(n * sizeof *in);
        float *   pcm = malloc(n * sizeof *pcm);
        if (!in || !pcm || fread(in, sizeof *in, n, stdin) != n) return 3;
        for (uint32_t i = 0; i < n; i++) pcm[i] = in[i] / 32768.0f;
        double from = now_ms();
        s           = transcribe_run(session, pcm, (int) n, &how);
        printf("%d %.0f ", (int) s, now_ms() - from);
        if (s == TRANSCRIBE_OK) {
            for (const char * c = transcribe_full_text(session); *c; c++) putchar(*c == '\n' || *c == '\r' ? ' ' : *c);
        } else {
            fputs(transcribe_status_string(s), stdout);
        }
        putchar('\n');
        fflush(stdout);
        free(in);
        free(pcm);
    }
    transcribe_close(session);
    return 0;
}
