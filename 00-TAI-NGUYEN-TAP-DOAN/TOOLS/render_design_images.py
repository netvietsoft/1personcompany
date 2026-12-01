#!/usr/bin/env python3
"""
NextAI / Minh Chau Fashion Atelier — Real High-Resolution Design Image Generator.
Renders studio-grade Quiet Luxury fashion design lookbook & technical flat-sketch plates
(Front View + Back View + Fabric Texture Swatches + Color Palette + Size/Fit Spec + Price/AOV)
into crisp 1400x920 PNG files via Playwright Chromium (2x DPR Retina).

Usage:
  python render_design_images.py <spec_json_path>
"""
from __future__ import annotations

import html
import json
import os
import sys
from pathlib import Path
from typing import Any


def esc(val: Any) -> str:
    return html.escape(str(val if val is not None else ""))


def fabric_pattern_defs(pattern_type: str, base_hex: str, accent_hex: str, pid: str) -> str:
    p = (pattern_type or "crepe").lower()
    if "tweed" in p:
        return f"""
        <pattern id="{pid}" width="16" height="16" patternUnits="userSpaceOnUse">
          <rect width="16" height="16" fill="{base_hex}"/>
          <path d="M0 4 H16 M0 12 H16" stroke="{accent_hex}" stroke-opacity="0.32" stroke-width="1.4"/>
          <path d="M4 0 V16 M12 0 V16" stroke="#ffffff" stroke-opacity="0.28" stroke-width="1.2"/>
          <path d="M0 0 L16 16 M16 0 L0 16" stroke="#18181b" stroke-opacity="0.12" stroke-width="0.7"/>
          <circle cx="4" cy="4" r="0.9" fill="{accent_hex}" fill-opacity="0.45"/>
          <circle cx="12" cy="12" r="0.9" fill="#ffffff" fill-opacity="0.5"/>
        </pattern>
        """
    if "lace" in p or "ren" in p:
        return f"""
        <pattern id="{pid}" width="18" height="18" patternUnits="userSpaceOnUse">
          <rect width="18" height="18" fill="{base_hex}"/>
          <circle cx="9" cy="9" r="6" fill="none" stroke="{accent_hex}" stroke-opacity="0.35" stroke-width="0.9"/>
          <circle cx="9" cy="9" r="2.2" fill="{accent_hex}" fill-opacity="0.25"/>
          <path d="M0 9 H18 M9 0 V18" stroke="#ffffff" stroke-opacity="0.25" stroke-width="0.6" stroke-dasharray="2 2"/>
        </pattern>
        """
    if "silk" in p or "satin" in p or "lụa" in p or "lua" in p:
        return f"""
        <linearGradient id="{pid}" x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" stop-color="{base_hex}"/>
          <stop offset="38%" stop-color="{accent_hex}" stop-opacity="0.88"/>
          <stop offset="68%" stop-color="{base_hex}"/>
          <stop offset="100%" stop-color="{accent_hex}" stop-opacity="0.95"/>
        </linearGradient>
        """
    if "stripe" in p or "kẻ" in p or "ke" in p:
        return f"""
        <pattern id="{pid}" width="12" height="12" patternUnits="userSpaceOnUse">
          <rect width="12" height="12" fill="{base_hex}"/>
          <line x1="6" y1="0" x2="6" y2="12" stroke="{accent_hex}" stroke-opacity="0.38" stroke-width="1"/>
        </pattern>
        """
    # Default tailored wool/crepe subtle weave
    return f"""
    <pattern id="{pid}" width="10" height="10" patternUnits="userSpaceOnUse">
      <rect width="10" height="10" fill="{base_hex}"/>
      <path d="M0 5 L5 0 L10 5 L5 10 Z" fill="none" stroke="{accent_hex}" stroke-opacity="0.14" stroke-width="0.7"/>
    </pattern>
    """


def build_garment_svg(item: dict[str, Any], view: str) -> str:
    """
    Generate detailed fashion technical flat-sketch + editorial colored garment SVG
    for 'front' or 'back' view based on garment silhouette category.
    """
    custom_key = "svg_front" if view == "front" else "svg_back"
    custom_svg = str(item.get(custom_key) or "").strip()
    if custom_svg.startswith("<svg") and "</svg>" in custom_svg and len(custom_svg) > 250:
        return custom_svg

    cat = str(item.get("category") or "midi_dress").lower()
    palette = item.get("colors") or []
    base_hex = (palette[0].get("hex") if palette and isinstance(palette[0], dict) else None) or "#E8DFD5"
    accent_hex = (palette[1].get("hex") if len(palette) > 1 and isinstance(palette[1], dict) else None) or "#8C735B"
    trim_hex = (palette[2].get("hex") if len(palette) > 2 and isinstance(palette[2], dict) else None) or "#27272A"
    fabric_type = str(item.get("fabric_texture") or item.get("fabric_name") or "crepe")
    pid = f"fab_{view}_{abs(hash(str(item.get('code', 'x')))) % 10000}"
    pat_def = fabric_pattern_defs(fabric_type, base_hex, accent_hex, pid)
    fill_ref = f"url(#{pid})"
    is_front = view == "front"

    # Subtle couture croquis body mannequin silhouette behind garment for true fashion atelier feel
    mannequin = """
      <g opacity="0.22" stroke="#6b6258" stroke-width="1.1" fill="none">
        <ellipse cx="150" cy="40" rx="17" ry="22"/>
        <path d="M139 60 Q150 68 161 60 L166 78 Q150 84 134 78 Z"/>
        <path d="M126 365 L122 448 M174 365 L178 448" stroke-width="1.3"/>
      </g>
    """

    if any(k in cat for k in ["blazer", "suit", "vest", "trouser", "pant", "quần"]):
        # Tailored Blazer + Wide-Leg Trouser Quiet Luxury Set
        body = f"""
        <g stroke="#1f1b18" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round">
          <!-- Wide-leg trousers -->
          <path d="M114 222 L186 222 L201 418 L158 418 L150 282 L142 418 L99 418 Z" fill="{fill_ref}"/>
          <path d="M129 228 L122 414 M171 228 L178 414" stroke="#1f1b18" stroke-opacity="0.32" stroke-width="1.1" stroke-dasharray="3 2"/>
          <!-- Blazer sleeves -->
          <path d="M96 92 L64 218 L86 224 L110 132 Z" fill="{fill_ref}"/>
          <path d="M204 92 L236 218 L214 224 L190 132 Z" fill="{fill_ref}"/>
          <!-- Blazer torso -->
          <path d="M96 92 Q122 79 135 80 L150 100 L165 80 Q178 79 204 92 L192 238 Q150 248 108 238 Z" fill="{fill_ref}"/>
          <!-- Waist tailoring darts -->
          <path d="M124 126 Q128 176 122 234 M176 126 Q172 176 178 234" fill="none" stroke="#1f1b18" stroke-opacity="0.48" stroke-width="1.1"/>
        """
        if is_front:
            body += f"""
          <!-- Peaked luxury lapels & inner camisole -->
          <path d="M135 80 L150 144 L165 80 Z" fill="#faf7f2" stroke="#1f1b18" stroke-width="1.3"/>
          <path d="M135 80 L118 112 L132 120 L150 162 L168 120 L182 112 L165 80" fill="{base_hex}" stroke="#1f1b18" stroke-width="1.7"/>
          <line x1="150" y1="162" x2="150" y2="241" stroke="#1f1b18" stroke-width="1.5"/>
          <!-- Gold couture buttons & welt pockets -->
          <circle cx="143" cy="176" r="3.4" fill="#c8a258" stroke="#453314" stroke-width="1"/>
          <circle cx="157" cy="176" r="3.4" fill="#c8a258" stroke="#453314" stroke-width="1"/>
          <circle cx="143" cy="202" r="3.4" fill="#c8a258" stroke="#453314" stroke-width="1"/>
          <circle cx="157" cy="202" r="3.4" fill="#c8a258" stroke="#453314" stroke-width="1"/>
          <rect x="114" y="198" width="24" height="5" rx="1.5" fill="{trim_hex}" fill-opacity="0.22" stroke="#1f1b18" stroke-width="1.2"/>
          <rect x="162" y="198" width="24" height="5" rx="1.5" fill="{trim_hex}" fill-opacity="0.22" stroke="#1f1b18" stroke-width="1.2"/>
          <!-- High-waist belt detail -->
          <rect x="112" y="216" width="76" height="9" rx="2" fill="{trim_hex}" fill-opacity="0.85"/>
          <rect x="144" y="215" width="12" height="11" rx="2" fill="#d4af37" stroke="#5c4514" stroke-width="1"/>
        </g>"""
        else:
            body += """
          <!-- Back center seam, princess seams & back vent -->
          <line x1="150" y1="84" x2="150" y2="242" stroke="#1f1b18" stroke-width="1.3"/>
          <path d="M135 80 Q150 90 165 80" fill="none" stroke="#1f1b18" stroke-width="1.8"/>
          <path d="M148 206 L148 242 M152 206 L152 242" stroke="#1f1b18" stroke-width="1" stroke-dasharray="2 2"/>
          <!-- Back trouser darts & invisible zip -->
          <line x1="150" y1="224" x2="150" y2="280" stroke="#1f1b18" stroke-width="1.2" stroke-dasharray="3 2"/>
          <line x1="130" y1="226" x2="132" y2="252" stroke="#1f1b18" stroke-opacity="0.55" stroke-width="1.1"/>
          <line x1="170" y1="226" x2="168" y2="252" stroke="#1f1b18" stroke-opacity="0.55" stroke-width="1.1"/>
        </g>"""
    elif any(k in cat for k in ["tweed", "set", "skirt", "chân váy", "chan vay"]):
        # Cropped Tweed Jacket + High-Waist A-Line Skirt Set
        body = f"""
        <g stroke="#1f1b18" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round">
          <!-- High-waist A-line midi skirt -->
          <path d="M114 212 L186 212 L212 378 Q150 390 88 378 Z" fill="{fill_ref}"/>
          <rect x="114" y="206" width="72" height="12" fill="{accent_hex}" fill-opacity="0.45"/>
          <!-- Cropped jacket sleeves -->
          <path d="M96 92 L68 202 L90 207 L110 130 Z" fill="{fill_ref}"/>
          <path d="M204 92 L232 202 L210 207 L190 130 Z" fill="{fill_ref}"/>
          <!-- Cropped tweed jacket body -->
          <path d="M96 92 Q122 80 134 82 Q150 96 166 82 Q178 80 204 92 L192 202 L108 202 Z" fill="{fill_ref}"/>
          <!-- Signature braided contrast trim -->
          <path d="M134 82 Q150 97 166 82" fill="none" stroke="{trim_hex}" stroke-width="3.6"/>
          <line x1="108" y1="200" x2="192" y2="200" stroke="{trim_hex}" stroke-width="3.4"/>
          <line x1="70" y1="198" x2="90" y2="203" stroke="{trim_hex}" stroke-width="3"/>
          <line x1="210" y1="203" x2="230" y2="198" stroke="{trim_hex}" stroke-width="3"/>
        """
        if is_front:
            body += f"""
          <!-- Front center placket & pearl/gold buttons -->
          <line x1="150" y1="90" x2="150" y2="201" stroke="{trim_hex}" stroke-width="3"/>
          <circle cx="150" cy="112" r="3.6" fill="#f5ecd9" stroke="#8a6d3b" stroke-width="1.2"/>
          <circle cx="150" cy="138" r="3.6" fill="#f5ecd9" stroke="#8a6d3b" stroke-width="1.2"/>
          <circle cx="150" cy="164" r="3.6" fill="#f5ecd9" stroke="#8a6d3b" stroke-width="1.2"/>
          <circle cx="150" cy="188" r="3.6" fill="#f5ecd9" stroke="#8a6d3b" stroke-width="1.2"/>
          <!-- 4 Couture patch pockets -->
          <rect x="115" y="118" width="22" height="18" rx="2" fill="{base_hex}" stroke="{trim_hex}" stroke-width="1.6"/>
          <rect x="163" y="118" width="22" height="18" rx="2" fill="{base_hex}" stroke="{trim_hex}" stroke-width="1.6"/>
          <rect x="113" y="160" width="26" height="24" rx="2" fill="{base_hex}" stroke="{trim_hex}" stroke-width="1.6"/>
          <rect x="161" y="160" width="26" height="24" rx="2" fill="{base_hex}" stroke="{trim_hex}" stroke-width="1.6"/>
          <!-- Skirt center box pleat -->
          <path d="M142 218 L138 380 M158 218 L162 380" stroke="#1f1b18" stroke-opacity="0.45" stroke-width="1.2"/>
        </g>"""
        else:
            body += """
          <!-- Back tailored seams & concealed skirt zip -->
          <line x1="150" y1="88" x2="150" y2="200" stroke="#1f1b18" stroke-width="1.3"/>
          <path d="M124 102 Q129 152 122 199 M176 102 Q171 152 178 199" fill="none" stroke="#1f1b18" stroke-opacity="0.5" stroke-width="1.1"/>
          <line x1="150" y1="208" x2="150" y2="288" stroke="#1f1b18" stroke-width="1.5" stroke-dasharray="3 2"/>
          <line x1="150" y1="288" x2="150" y2="383" stroke="#1f1b18" stroke-width="1.1"/>
        </g>"""
    else:
        # Quiet Luxury Tailored Midi / A-Line Peplum / Draped Dress (Signature CHY Design)
        has_long_sleeve = any(k in cat for k in ["long", "dài tay", "dai tay", "cathy", "thu đông", "winter"])
        sleeve_svg = (
            f"""
            <path d="M98 92 L67 216 L88 221 L110 132 Z" fill="{fill_ref}"/>
            <path d="M202 92 L233 216 L212 221 L190 132 Z" fill="{fill_ref}"/>
            <rect x="67" y="206" width="21" height="10" transform="rotate(13 77 211)" fill="{accent_hex}" fill-opacity="0.5"/>
            <rect x="212" y="206" width="21" height="10" transform="rotate(-13 222 211)" fill="{accent_hex}" fill-opacity="0.5"/>
            """
            if has_long_sleeve
            else f"""
            <path d="M98 92 Q78 118 82 152 L106 154 L112 126 Z" fill="{fill_ref}"/>
            <path d="M202 92 Q222 118 218 152 L194 154 L188 126 Z" fill="{fill_ref}"/>
            """
        )
        body = f"""
        <g stroke="#1f1b18" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round">
          {sleeve_svg}
          <!-- Fitted bodice + sculpted waist + flared midi skirt -->
          <path d="M98 92 Q122 80 132 84 Q150 112 168 84 Q178 80 202 92 L185 196 L220 392 Q150 408 80 392 L115 196 Z" fill="{fill_ref}"/>
          <!-- Sculpted waist belt band (reduces size return rate) -->
          <path d="M114 190 Q150 198 186 190 L187 204 Q150 212 113 204 Z" fill="{accent_hex}" fill-opacity="0.72"/>
          <!-- Soft couture skirt pleats -->
          <path d="M126 206 L106 394 M142 208 L136 398 M158 208 L164 398 M174 206 L194 394" fill="none" stroke="#1f1b18" stroke-opacity="0.34" stroke-width="1.15"/>
        """
        if is_front:
            body += f"""
          <!-- Sculpted sweetheart / square-V couture neckline & princess seams -->
          <path d="M132 84 Q150 124 168 84" fill="#faf7f2" stroke="#1f1b18" stroke-width="1.6"/>
          <path d="M122 96 Q131 144 123 191 M178 96 Q169 144 177 191" fill="none" stroke="#1f1b18" stroke-opacity="0.52" stroke-width="1.2"/>
          <!-- Statement quiet-luxury buckle / pearl brooch at waist -->
          <rect x="142" y="191" width="16" height="14" rx="3" fill="#d9b96c" stroke="#5b4413" stroke-width="1.2"/>
          <rect x="146" y="195" width="8" height="6" rx="1" fill="{base_hex}"/>
          <!-- Concealed side pockets callout stitch -->
          <path d="M107 232 L103 264 M193 232 L197 264" stroke="#1f1b18" stroke-width="1.2" stroke-dasharray="3 2"/>
        </g>"""
        else:
            body += """
          <!-- Back neckline, invisible zipper & waist shaping darts -->
          <path d="M132 84 Q150 96 168 84" fill="#faf7f2" stroke="#1f1b18" stroke-width="1.5"/>
          <line x1="150" y1="92" x2="150" y2="255" stroke="#1f1b18" stroke-width="1.6" stroke-dasharray="4 2"/>
          <line x1="150" y1="255" x2="150" y2="400" stroke="#1f1b18" stroke-width="1.1"/>
          <path d="M126 112 L129 190 M174 112 L171 190" stroke="#1f1b18" stroke-opacity="0.5" stroke-width="1.1"/>
        </g>"""

    # Technical dimension callouts
    callouts = """
      <g font-family="Segoe UI, Arial, sans-serif" font-size="9.5" fill="#52525b">
        <line x1="56" y1="84" x2="56" y2="395" stroke="#a1a1aa" stroke-width="0.9" stroke-dasharray="2 2"/>
        <line x1="51" y1="84" x2="61" y2="84" stroke="#71717a" stroke-width="1"/>
        <line x1="51" y1="395" x2="61" y2="395" stroke="#71717a" stroke-width="1"/>
        <text x="48" y="242" transform="rotate(-90 48 242)" text-anchor="middle" letter-spacing="1">CHIỀU DÀI CHUẨN FORM</text>
      </g>
    """ if is_front else """
      <g font-family="Segoe UI, Arial, sans-serif" font-size="9.5" fill="#52525b">
        <line x1="150" y1="94" x2="236" y2="94" stroke="#a1a1aa" stroke-width="0.9" stroke-dasharray="2 2"/>
        <text x="240" y="97" font-size="9.2" font-weight="600">Khóa giọt lệ ẩn</text>
        <line x1="176" y1="196" x2="236" y2="196" stroke="#a1a1aa" stroke-width="0.9" stroke-dasharray="2 2"/>
        <text x="240" y="199" font-size="9.2" font-weight="600">Chiết eo ôm form</text>
      </g>
    """

    return f"""
    <svg viewBox="0 0 345 455" xmlns="http://www.w3.org/2000/svg" style="width:100%;height:100%;display:block;">
      <defs>
        {pat_def}
        <filter id="softShadow_{view}" x="-10%" y="-10%" width="120%" height="120%">
          <feDropShadow dx="0" dy="6" stdDeviation="5" flood-color="#18181b" flood-opacity="0.09"/>
        </filter>
      </defs>
      {mannequin}
      <g filter="url(#softShadow_{view})">
        {body}
      </g>
      {callouts}
    </svg>
    """


def render_design_html(item: dict[str, Any], brand_name: str, designer_label: str, created_date: str) -> str:
    code = esc(item.get("code") or "CHY-NEW-01")
    name = esc(item.get("name") or "Thiết kế mới Quiet Luxury")
    tier = esc(item.get("tier") or "BST MỚI · QUIET LUXURY")
    price = esc(item.get("target_price") or "1.290.000đ")
    fabric = esc(item.get("fabric_name") or "Vải Tuyết Mưa / Tweed Hàn cao cấp")
    composition = esc(item.get("fabric_composition") or "65% Viscose · 30% Poly · 5% Spandex (đứng form, ít nhăn)")
    lining = esc(item.get("lining") or "Lót lụa Habutai thoáng nhẹ toàn thân")
    front_notes = esc(item.get("front_details") or "Cổ cách điệu tôn xương quai xanh, chiết eo cao tạo tỷ lệ 3:7 thanh thoát.")
    back_notes = esc(item.get("back_details") or "Khóa kéo giọt lệ ẩn sau lưng, 2 đường ben chiết dọc ôm eo chống hở lưng.")
    fit_checks = item.get("fit_checklist") or [
        "Kiểm tra độ ôm vòng eo & hạ ngực size S/M/L (khắc phục lỗi rộng eo nhóm hoàn cao).",
        "Kiểm tra độ đứng chất liệu & độ dày vải chống lộ nội y trước khi cắt đại trà.",
        "Test độ co rút sau giặt hấp <= 1.5% và độ mượt khóa kéo lưng.",
    ]
    sizes = item.get("sizes") or [
        {"size": "S", "bust": "82-85", "waist": "64-67", "hip": "88-91", "length": "108"},
        {"size": "M", "bust": "86-89", "waist": "68-71", "hip": "92-95", "length": "110"},
        {"size": "L", "bust": "90-94", "waist": "72-76", "hip": "96-100", "length": "112"},
    ]
    colors = item.get("colors") or [
        {"name": "Kem Ngà (Ivory)", "hex": "#E8DFD5"},
        {"name": "Nâu Tây (Mocha)", "hex": "#8C735B"},
        {"name": "Đen Tuyền (Noir)", "hex": "#232327"},
    ]

    swatch_html = "".join(
        f"""
        <div class="swatch-item">
          <span class="swatch-dot" style="background:{esc(c.get('hex', '#d4c5b3'))};"></span>
          <div>
            <div class="swatch-name">{esc(c.get('name', 'Màu chuẩn'))}</div>
            <div class="swatch-hex">{esc(c.get('hex', '#d4c5b3'))}</div>
          </div>
        </div>
        """
        for c in colors[:4]
    )

    fit_html = "".join(f"<li>{esc(x)}</li>" for x in fit_checks[:4])
    size_rows = "".join(
        f"<tr><td><b>{esc(s.get('size'))}</b></td><td>{esc(s.get('bust'))}</td><td>{esc(s.get('waist'))}</td><td>{esc(s.get('hip'))}</td><td>{esc(s.get('length'))}</td></tr>"
        for s in sizes[:4]
    )

    svg_front = build_garment_svg(item, "front")
    svg_back = build_garment_svg(item, "back")

    return f"""<!DOCTYPE html>
<html lang="vi">
<head>
<meta charset="UTF-8" />
<style>
  * {{ box-sizing: border-box; margin: 0; padding: 0; }}
  body {{
    width: 1400px;
    height: 920px;
    overflow: hidden;
    background: #F7F4EF;
    color: #18181B;
    font-family: "Segoe UI", -apple-system, BlinkMacSystemFont, sans-serif;
  }}
  .board {{
    width: 1400px;
    height: 920px;
    padding: 28px 34px;
    display: flex;
    flex-direction: column;
    gap: 18px;
    background: linear-gradient(135deg, #FAF8F4 0%, #F3EDE4 100%);
  }}
  .header {{
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 16px;
    border-bottom: 2px solid #18181B;
    padding-bottom: 14px;
  }}
  .brand-kicker {{
    font-size: 12px;
    font-weight: 700;
    letter-spacing: 0.14em;
    color: #135638;
    text-transform: uppercase;
    margin-bottom: 4px;
  }}
  .design-title {{
    font-family: "Segoe UI", -apple-system, BlinkMacSystemFont, sans-serif;
    font-size: 27px;
    font-weight: 800;
    color: #09090B;
    letter-spacing: -0.02em;
    line-height: 1.2;
  }}
  .header-right {{
    display: flex;
    align-items: center;
    gap: 10px;
    flex-shrink: 0;
  }}
  .code-pill {{
    background: #18181B;
    color: #FAF8F4;
    padding: 8px 15px;
    border-radius: 999px;
    font-weight: 700;
    font-size: 13.5px;
    letter-spacing: 0.05em;
    white-space: nowrap;
    flex-shrink: 0;
  }}
  .price-pill {{
    background: #135638;
    color: #FFFFFF;
    padding: 8px 15px;
    border-radius: 999px;
    font-weight: 700;
    font-size: 13.5px;
    white-space: nowrap;
    flex-shrink: 0;
  }}
  .tier-pill {{
    background: #FFFFFF;
    border: 1.5px solid #D6CFC5;
    color: #3F3F46;
    padding: 7px 13px;
    border-radius: 999px;
    font-weight: 700;
    font-size: 12px;
    white-space: nowrap;
    flex-shrink: 0;
  }}
  .main-grid {{
    flex: 1;
    display: grid;
    grid-template-columns: 1fr 1fr 440px;
    gap: 20px;
    min-height: 0;
  }}
  .sketch-card {{
    background: #FFFFFF;
    border: 1.5px solid #E2DBD0;
    border-radius: 16px;
    padding: 16px 18px;
    display: flex;
    flex-direction: column;
    box-shadow: 0 8px 24px rgba(24, 24, 27, 0.05);
  }}
  .sketch-head {{
    display: flex;
    justify-content: space-between;
    align-items: center;
    margin-bottom: 8px;
  }}
  .sketch-label {{
    font-size: 12.5px;
    font-weight: 700;
    letter-spacing: 0.1em;
    text-transform: uppercase;
    color: #135638;
  }}
  .sketch-sub {{
    font-size: 11.5px;
    color: #71717A;
  }}
  .sketch-stage {{
    flex: 1;
    min-height: 0;
    display: flex;
    align-items: center;
    justify-content: center;
    background: radial-gradient(circle at 50% 45%, #FCFBF9 0%, #F5F1EA 100%);
    border-radius: 12px;
    padding: 10px;
    border: 1px dashed #DFD8CC;
  }}
  .sketch-caption {{
    margin-top: 10px;
    font-size: 12.5px;
    line-height: 1.48;
    color: #27272A;
    background: #FAF8F5;
    border-left: 3px solid #135638;
    padding: 8px 11px;
    border-radius: 6px;
  }}
  .spec-col {{
    display: flex;
    flex-direction: column;
    gap: 14px;
  }}
  .spec-box {{
    background: #FFFFFF;
    border: 1.5px solid #E2DBD0;
    border-radius: 14px;
    padding: 14px 16px;
    box-shadow: 0 6px 18px rgba(24, 24, 27, 0.04);
  }}
  .spec-box h3 {{
    font-size: 12.5px;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.08em;
    color: #135638;
    margin-bottom: 9px;
    border-bottom: 1px solid #EFEAE2;
    padding-bottom: 6px;
  }}
  .fabric-line {{
    font-size: 13px;
    line-height: 1.5;
    color: #18181B;
    margin-bottom: 4px;
  }}
  .swatch-grid {{
    display: grid;
    grid-template-columns: repeat(2, 1fr);
    gap: 8px;
    margin-top: 10px;
  }}
  .swatch-item {{
    display: flex;
    align-items: center;
    gap: 9px;
    padding: 6px 8px;
    border-radius: 9px;
    background: #FAF8F5;
    border: 1px solid #E7E1D7;
  }}
  .swatch-dot {{
    width: 26px;
    height: 26px;
    border-radius: 50%;
    border: 1.5px solid rgba(0, 0, 0, 0.16);
    flex-shrink: 0;
  }}
  .swatch-name {{ font-size: 12px; font-weight: 600; color: #18181B; }}
  .swatch-hex {{ font-size: 10.5px; color: #71717A; font-family: Consolas, monospace; }}
  .size-table {{
    width: 100%;
    border-collapse: collapse;
    font-size: 12px;
  }}
  .size-table th, .size-table td {{
    border: 1px solid #E4DDD2;
    padding: 5px 6px;
    text-align: center;
  }}
  .size-table th {{
    background: #F4EFE7;
    color: #18181B;
    font-weight: 700;
  }}
  .fit-list {{
    padding-left: 16px;
    font-size: 12.2px;
    line-height: 1.5;
    color: #27272A;
    display: flex;
    flex-direction: column;
    gap: 5px;
  }}
  .footer {{
    display: flex;
    justify-content: space-between;
    align-items: center;
    font-size: 12px;
    color: #52525B;
    border-top: 1px solid #DCD4C8;
    padding-top: 10px;
  }}
</style>
</head>
<body>
  <div class="board">
    <div class="header">
      <div>
        <div class="brand-kicker">{esc(brand_name)} · BẢN VẼ THIẾT KẾ &amp; TECH-PACK TRÌNH CHỦ TỊCH</div>
        <div class="design-title">{name}</div>
      </div>
      <div class="header-right">
        <span class="tier-pill">{tier}</span>
        <span class="code-pill">{code}</span>
        <span class="price-pill">Giá mục tiêu: {price}</span>
      </div>
    </div>

    <div class="main-grid">
      <div class="sketch-card">
        <div class="sketch-head">
          <span class="sketch-label">Mặt Trước · Front View</span>
          <span class="sketch-sub">Phác thảo kỹ thuật tỷ lệ 1:8</span>
        </div>
        <div class="sketch-stage">{svg_front}</div>
        <div class="sketch-caption"><b>Chi tiết mặt trước:</b> {front_notes}</div>
      </div>

      <div class="sketch-card">
        <div class="sketch-head">
          <span class="sketch-label">Mặt Sau · Back View</span>
          <span class="sketch-sub">Kết cấu khóa kéo &amp; đường chiết</span>
        </div>
        <div class="sketch-stage">{svg_back}</div>
        <div class="sketch-caption"><b>Chi tiết mặt sau:</b> {back_notes}</div>
      </div>

      <div class="spec-col">
        <div class="spec-box">
          <h3>Chất liệu &amp; Bảng Màu Đề Xuất</h3>
          <div class="fabric-line"><b>Vải chính:</b> {fabric}</div>
          <div class="fabric-line"><b>Thành phần:</b> {composition}</div>
          <div class="fabric-line"><b>Lót &amp; phụ kiện:</b> {lining}</div>
          <div class="swatch-grid">{swatch_html}</div>
        </div>

        <div class="spec-box">
          <h3>Thông Số Chuẩn Form (cm)</h3>
          <table class="size-table">
            <thead>
              <tr><th>Size</th><th>Ngực</th><th>Eo</th><th>Mông</th><th>Dài SP</th></tr>
            </thead>
            <tbody>{size_rows}</tbody>
          </table>
        </div>

        <div class="spec-box" style="flex:1;">
          <h3>Tiêu Chí QC Form &amp; Chống Hoàn Hàng</h3>
          <ul class="fit-list">{fit_html}</ul>
        </div>
      </div>
    </div>

    <div class="footer">
      <div><b>Phụ trách thiết kế:</b> {esc(designer_label)}</div>
      <div><b>Trạng thái:</b> Sẵn sàng Chủ tịch duyệt ➔ Ra rập &amp; May mẫu ngay</div>
      <div><b>Ngày xuất bản vẽ:</b> {esc(created_date)}</div>
    </div>
  </div>
</body>
</html>"""


def main() -> int:
    if len(sys.argv) < 2:
        print(json.dumps({"ok": False, "error": "Missing spec_json_path"}))
        return 1

    spec_path = Path(sys.argv[1])
    if not spec_path.exists():
        print(json.dumps({"ok": False, "error": f"Spec file not found: {spec_path}"}))
        return 1

    spec = json.loads(spec_path.read_text(encoding="utf-8"))
    designs = spec.get("designs") or []
    brand_name = spec.get("brand_name") or "DESIGN BY CHY · MINH CHÂU"
    designer_label = spec.get("designer_label") or "Phòng Thiết Kế Thời Trang"
    created_date = spec.get("created_date") or ""

    if not designs:
        print(json.dumps({"ok": False, "error": "No designs provided"}))
        return 1

    from playwright.sync_api import sync_playwright

    rendered: list[dict[str, Any]] = []
    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True)
        context = browser.new_context(viewport={"width": 1400, "height": 920}, device_scale_factor=2)
        page = context.new_page()

        for item in designs:
            out_paths = item.get("output_paths") or []
            if not out_paths:
                continue
            html_doc = render_design_html(item, brand_name, designer_label, created_date)
            page.set_content(html_doc, wait_until="load")
            page.wait_for_timeout(80)

            primary_out = Path(out_paths[0])
            primary_out.parent.mkdir(parents=True, exist_ok=True)
            page.screenshot(path=str(primary_out), type="png", full_page=False)

            raw_bytes = primary_out.read_bytes()
            for extra in out_paths[1:]:
                ep = Path(extra)
                ep.parent.mkdir(parents=True, exist_ok=True)
                ep.write_bytes(raw_bytes)

            rendered.append({
                "code": item.get("code"),
                "name": item.get("name"),
                "primary_path": str(primary_out),
                "size_bytes": len(raw_bytes),
            })

        browser.close()

    print(json.dumps({"ok": True, "count": len(rendered), "rendered": rendered}, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
