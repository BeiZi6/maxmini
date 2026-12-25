#include <metal_stdlib>
using namespace metal;

/// Maxmini 120Hz SDF Marquee Border Glow Shader (Reviewed 10-arg signature, zero smoothstep UB).
/// Invoked on an outset-expanded non-empty pixel canvas (.white.opacity(0.001)) so outer glow never clips.
[[ stitchable ]] half4 marqueeBorderGlow(
    float2 position,
    half4 color,
    float2 size,
    float outset,
    float cornerRadius,
    float phase,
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

    // MSL mandates edge0 < edge1 strictly for smoothstep to avoid undefined behavior.
    float halfLine = max(lineWidth * 0.5, 0.001);
    float coreMask = 1.0 - smoothstep(0.0, halfLine, abs(dist));
    float haloMask = exp(-max(abs(dist) - halfLine, 0.0) / max(glowFalloff, 0.001)) * 0.55;

    float outerFadeStart = max(outset * 0.6, halfLine);
    float outerFadeEnd = max(outset - 0.5, outerFadeStart + 0.001);
    float outerBoundFade = 1.0 - smoothstep(outerFadeStart, outerFadeEnd, max(dist, 0.0));

    float mask = clamp((coreMask + haloMask) * outerBoundFade, 0.0, 1.0) * clamp(intensity, 0.0, 1.0);

    // Dual chasing comet-tail sweep (primary crest + 180 deg secondary crest, guarding atan2(0,0)).
    float angle = (dot(p, p) > 1e-6) ? atan2(p.y, p.x) : 0.0;
    float wave1 = pow(0.5 + 0.5 * cos(angle - phase), 3.0);
    float wave2 = pow(0.5 + 0.5 * cos(angle - phase + 3.14159265), 4.0) * 0.7;
    float sweep = clamp(0.18 + wave1 + wave2, 0.0, 1.0);

    half4 palette = mix(mix(c1, c2, half(wave1)), c3, half(wave2));
    half a = half(mask * sweep) * palette.a;
    return half4(palette.rgb * a, a);
}
