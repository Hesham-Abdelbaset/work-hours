package com.itsheco.workhours;

/** JVM-only executable policy tests. */
public final class InterstitialFrequencyPolicyTest {
    private static void check(boolean condition, String message) {
        if (!condition) throw new AssertionError(message);
    }

    public static void main(String[] args) {
        check(!InterstitialFrequencyPolicy.canShow(0), "no actions");
        int onlySave = InterstitialFrequencyPolicy.nextCount(0);
        check(!InterstitialFrequencyPolicy.canShow(onlySave), "one isolated save does not show an ad");
        int calculationThenSave = InterstitialFrequencyPolicy.nextCount(InterstitialFrequencyPolicy.nextCount(0));
        check(InterstitialFrequencyPolicy.canShow(calculationThenSave), "genuine calculation + confirmed save eligible");
        // After an ad attempt the count is reset: another calculate + confirmed save is
        // eligible immediately, with no five-minute or two-record requirement.
        check(InterstitialFrequencyPolicy.canShow(InterstitialFrequencyPolicy.nextCount(InterstitialFrequencyPolicy.nextCount(0))), "next completed form eligible");
        check(InterstitialFrequencyPolicy.nextCount(calculationThenSave) == 2, "counter is capped");
        check(InterstitialFrequencyPolicy.nextCount(-3) == 1, "invalid negative counter clamped");
        check(!InterstitialFrequencyPolicy.canShow(InterstitialFrequencyPolicy.nextCount(0)), "ad does not repeat on a lone next save");
        System.out.println("All 7 native interstitial action-spacing checks passed.");
    }
}
