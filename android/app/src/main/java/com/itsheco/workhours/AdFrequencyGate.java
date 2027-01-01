package com.itsheco.workhours;

/** Shared frequency rules for both completed save and print events. */
final class AdFrequencyGate {
    static final long MIN_INTERVAL_MS = 120_000L;
    private AdFrequencyGate() { }
    static boolean canShow(long lastShown, int completedActions, long now) {
        if (completedActions < 1) return false;
        if (lastShown == 0) return true;
        return completedActions >= 2 && now >= lastShown
            && now - lastShown >= MIN_INTERVAL_MS;
    }
}
