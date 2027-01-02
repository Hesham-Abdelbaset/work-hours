package com.itsheco.workhours;

/** Geometry checks independent of Android UI; never permit clipping or out-of-bounds ads. */
final class BannerGeometry {
    private BannerGeometry() { }
    static boolean validCssRect(double x, double y, double w, double h, double vw, double vh) {
        return Double.isFinite(x) && Double.isFinite(y) && Double.isFinite(w) && Double.isFinite(h)
            && Double.isFinite(vw) && Double.isFinite(vh)
            && vw > 0 && vh > 0 && x >= 0 && y >= 0 && w >= 120 && h >= 32
            && x + w <= vw + .1 && y + h <= vh + .1;
    }
    static boolean matchesViewport(double scale, double cssHeight, int nativeHeight) {
        return Double.isFinite(scale) && scale > 0 && nativeHeight > 0
            && Math.abs(cssHeight * scale - nativeHeight) <= Math.max(8, nativeHeight * .04);
    }
    static boolean fitsPixels(int x, int y, int w, int h, int parentW, int parentH) {
        return x >= 0 && y >= 0 && w > 0 && h > 0
            && (long)x + w <= parentW && (long)y + h <= parentH;
    }
}
