#include <metal_stdlib>
using namespace metal;

/// Sunny V3 120Hz Touch-Origin SDF Marquee Border Glow Shader (zero smoothstep UB).
/// Expands symmetrically along both sides of the rounded border starting from `touchOriginUV`.
[[ stitchable ]] half4 marqueeBorderGlow(
    float2 position,
    half4 color,
    float2 size,
    float outset,
    float cornerRadius,
    float elapsed,
    float rps,
    float revealProgress,
    float2 touchOriginUV,
    float lineWidth,
    float glowFalloff,
    float intensity,
    half4 c1,
    half4 c2,
    half4 c3
) {
    (void)color;
    float2 innerSize = max(size - float2(outset * 2.0), float2(2.0));
    float2 halfSize = innerSize * 0.5;
    float2 p = position - size * 0.5;
    float r = clamp(cornerRadius, 0.0, min(halfSize.x, halfSize.y));

    float2 q = abs(p) - halfSize + float2(r);
    float dist = length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r;

    float halfLine = max(lineWidth * 0.5, 0.001);
    float coreMask = 1.0 - smoothstep(0.0, halfLine, abs(dist));
    float haloMask = exp(-max(abs(dist) - halfLine, 0.0) / max(glowFalloff, 0.001)) * 0.55;

    float outerFadeStart = max(outset * 0.6, halfLine);
    float outerFadeEnd = max(outset - 0.5, outerFadeStart + 0.001);
    float outerBoundFade = 1.0 - smoothstep(outerFadeStart, outerFadeEnd, max(dist, 0.0));

    // 1. Spatial wave-front reveal originating from exact tap point touchOriginUV
    float2 clampedUV = clamp(touchOriginUV, float2(0.0), float2(1.0));
    float2 originP = (clampedUV - 0.5) * innerSize;
    float2 farthestCorner = float2(
        originP.x >= 0.0 ? -halfSize.x : halfSize.x,
        originP.y >= 0.0 ? -halfSize.y : halfSize.y
    );
    float maxReach = max(length(farthestCorner - originP) + outset, 8.0);
    float distFromTap = length(p - originP);
    float waveFront = clamp(revealProgress, 0.0, 1.0) * (maxReach + 36.0);
    float feather = 32.0;
    float revealEdge0 = max(waveFront - feather, 0.0);
    float revealEdge1 = max(waveFront, revealEdge0 + 0.001);
    float spatialReveal = (revealProgress >= 0.999)
        ? 1.0
        : (1.0 - smoothstep(revealEdge0, revealEdge1, distFromTap));

    // Subtle initial spark at the finger tap point that decays cleanly over 0.45s
    float originSpark = exp(-distFromTap / 26.0) * exp(-max(elapsed, 0.0) * 4.2) * 0.65;

    // 2. Cruise sweep phase locked to touchOriginUV polar angle for seamless launch
    float originAngle = (dot(originP, originP) > 1e-6) ? atan2(originP.y, originP.x) : 0.0;
    float phase = originAngle + elapsed * rps * 6.2831853;
    float angle = (dot(p, p) > 1e-6) ? atan2(p.y, p.x) : 0.0;

    float wave1 = pow(0.5 + 0.5 * cos(angle - phase), 3.0);
    float wave2 = pow(0.5 + 0.5 * cos(angle - phase + 3.14159265), 4.0) * 0.68;
    float sweep = clamp(0.16 + wave1 + wave2 + originSpark, 0.0, 1.0);

    float mask = clamp((coreMask + haloMask) * outerBoundFade, 0.0, 1.0)
               * clamp(intensity, 0.0, 1.0)
               * spatialReveal;

    half4 palette = mix(mix(c1, c2, half(wave1)), c3, half(min(wave2 + originSpark, 1.0)));
    half a = half(mask * sweep) * palette.a;
    return half4(palette.rgb * a, a);
}
