package com.itsheco.workhours;

import org.junit.Test;
import static org.junit.Assert.*;

public class AdFrequencyGateTest {
    @Test public void firstCompletedActionCanDisplay() {
        assertFalse(AdFrequencyGate.canShow(0L, 0, 1000L));
        assertTrue(AdFrequencyGate.canShow(0L, 1, 1000L));
    }
    @Test public void bothPlacementsShareTwoActionAndTimeCap() {
        long last = 100_000L;
        assertFalse(AdFrequencyGate.canShow(last, 1, last + 180_000L));
        assertFalse(AdFrequencyGate.canShow(last, 2, last + 119_999L));
        assertTrue(AdFrequencyGate.canShow(last, 2, last + 120_000L));
        assertFalse(AdFrequencyGate.canShow(last, 2, last - 1000L));
    }
}
