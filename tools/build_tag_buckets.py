#!/usr/bin/env python3
"""
Classify tags into prompt-order buckets using the bundled tag-group data (no network).

Buckets (character prompt order):
  subject     boy / girl / counts / gender          (1girl, male, solo …)
  identity    characters and series                 (tag category character / copyright)
  species     species and body form                 (wolf, anthro, feral …)
  perspective view angle, framing, gaze, focus      (from above, upper body, looking at viewer …)
  pose        posture and gestures                  (sitting, arms up, peace sign …)
  action      verbs, holding, interactions, sex     (running, holding sword, hug …)
  body        appearance: hair, eyes, face, body    (long hair, blue eyes, smile, breasts …)
  attire      clothing and accessories
  object      things in the picture
  scene       background, location, lighting, plants, weather
  style       art style, medium, techniques, artists, meta

Writes data/tag_buckets.json: {"buckets": [...], "labels": [...], "tags": {tag: [bucket, label]}}
"""
import json
import re
from pathlib import Path

DATA = Path(__file__).resolve().parent.parent / "data"
BUCKETS = ["subject", "identity", "species", "perspective", "pose", "action", "body", "attire", "object", "scene", "style"]
PRIO = {b: i for i, b in enumerate(BUCKETS)}

# (site, page, section regex or None, bucket, label or None (= page title / section))
RULES = [
    # ---------------- subject
    ("danbooru", "tag_group:character_count", r"^Counter Tags", "subject", "Count"),
    ("e621", "tag_group:genders", r"Main Tags", "subject", "Gender"),
    # ---------------- species / form
    ("e621", "tag_group:species", None, "species", "Species"),
    ("e621", "tag_group:fictional_species", None, "species", "Species"),
    ("e621", "tag_group:body_types", None, "species", "Body type"),
    # ---------------- perspective
    ("danbooru", "tag_group:image_composition", r"^(View Angle|Body in frame|Perspective)", "perspective", None),
    ("danbooru", "tag_group:focus_tags", r"^(General|Body parts|Gender|Objects|Other)", "perspective", "Focus"),
    ("danbooru", "tag_group:eyes_tags", r"^Gazes", "perspective", "Gaze"),
    ("danbooru", "tag_group:posture", r"^Posture of the head", "perspective", "Gaze / head"),
    ("e621", "tag_group:optics", r"(Camera Angle|Camera Framing|Point of View|looking|General|Camera Perspective)", "perspective", None),
    # ---------------- pose
    ("danbooru", "tag_group:posture", r"^(?!Posture of at least|Hugging|Carrying)", "pose", "Pose"),
    ("danbooru", "tag_group:gestures", None, "pose", "Gesture"),
    ("e621", "tag_group:pose", r"^(?!Head › Two|Tail › Interaction|Body leaning against/laying › Carrying)", "pose", "Pose"),
    # ---------------- action
    ("danbooru", "tag_group:posture", r"^(Posture of at least|Hugging|Carrying)", "action", "Interaction"),
    ("danbooru", "tag_group:verbs_and_gerunds", None, "action", "Action"),
    ("danbooru", "tag_group:holding_tags", None, "action", "Holding"),
    ("danbooru", "tag_group:sex_acts", None, "action", "Sex act"),
    ("danbooru", "tag_group:simulated_sex_acts", None, "action", "Sex act"),
    ("danbooru", "tag_group:sexual_positions", None, "action", "Sex position"),
    ("danbooru", "tag_group:dances", None, "action", "Dance"),
    ("e621", "tag_group:pose", r"^(Head › Two|Tail › Interaction|Body leaning against/laying › Carrying)", "action", "Interaction"),
    ("e621", "tag_group:character_moving", None, "action", "Movement"),
    ("e621", "tag_group:touching", None, "action", "Touching"),
    ("e621", "tag_group:penetration_tags", None, "action", "Sex act"),
    ("e621", "tag_group:sex_positions", None, "action", "Sex position"),
    # ---------------- body
    ("danbooru", "tag_group:hair_color", None, "body", "Hair colour"),
    ("danbooru", "tag_group:hair_styles", None, "body", "Hair style"),
    ("danbooru", "tag_group:hair", None, "body", "Hair"),
    ("danbooru", "tag_group:eyes_tags", r"^(?!Gazes|Accessories)", "body", "Eyes"),
    ("danbooru", "tag_group:eyebrows", None, "body", "Eyebrows"),
    ("danbooru", "tag_group:face_tags", r"^(Main|Emotions|Sexual|Smile|Smug|Surprised|Emotes|Looking)", "body", "Expression"),
    ("danbooru", "tag_group:nose", None, "body", "Face"),
    ("danbooru", "tag_group:ears_tags", None, "body", "Ears"),
    ("danbooru", "tag_group:breasts_tags", None, "body", "Breasts"),
    ("danbooru", "tag_group:ass", None, "body", "Body"),
    ("danbooru", "tag_group:pussy", None, "body", "Genitals"),
    ("danbooru", "tag_group:body_parts", None, "body", "Body"),
    ("danbooru", "tag_group:hands", None, "body", "Hands"),
    ("danbooru", "tag_group:feet", None, "body", "Feet"),
    ("danbooru", "tag_group:shoulders", None, "body", "Body"),
    ("danbooru", "tag_group:skin_color", None, "body", "Skin"),
    ("danbooru", "tag_group:wings", None, "body", "Wings"),
    ("danbooru", "tag_group:injury", None, "body", "Injury"),
    ("e621", "tag_group:hair", None, "body", "Hair"),
    ("e621", "tag_group:anatomy", None, "body", "Anatomy"),
    ("e621", "tag_group:feral_anatomy", None, "body", "Anatomy"),
    ("e621", "tag_group:figures", None, "body", "Figure"),
    ("e621", "tag_group:weight", None, "body", "Figure"),
    ("e621", "tag_group:markings", None, "body", "Markings"),
    ("e621", "tag_group:body_appearance", None, "body", "Appearance"),
    ("e621", "tag_group:facial_expressions", None, "body", "Expression"),
    ("e621", "tag_group:piercing", None, "body", "Piercing"),
    # ---------------- attire
    *[("danbooru", f"tag_group:{p}", None, "attire", l) for p, l in [
        ("attire", "Clothing"), ("accessories", "Accessories"), ("handwear", "Handwear"), ("headwear", "Headwear"),
        ("legwear", "Legwear"), ("mask", "Mask"), ("neck_and_neckwear", "Neckwear"), ("sexual_attire", "Clothing"),
        ("sleeves", "Sleeves"), ("swimsuit", "Swimwear"), ("eyewear", "Eyewear"), ("fashion_style", "Fashion"),
        ("cultural_clothing", "Clothing"), ("makeup", "Makeup"), ("covering", "Covering"), ("nudity", "Nudity"),
        ("list_of_uniforms", "Uniform")]],
    ("danbooru", "tag_group:eyes_tags", r"^Accessories", "attire", "Eyewear"),
    *[("e621", f"tag_group:{p}", None, "attire", l) for p, l in [("clothes", "Clothing"), ("nudity", "Nudity"), ("outfits", "Outfit"), ("fashion", "Fashion")]],
    # ---------------- objects
    *[("danbooru", f"tag_group:{p}", None, "object", "Object") for p in [
        "computer", "list_of_airplanes", "list_of_armor", "list_of_ground_vehicles", "list_of_helicopters", "list_of_microphones",
        "list_of_ships", "list_of_weapons", "audio_tags", "cards", "doors_and_gates", "sex_objects", "food_tags", "technology"]],
    ("e621", "tag_group:food", None, "object", "Food"),
    ("e621", "tag_group:weapons", None, "object", "Weapon"),
    # ---------------- scene
    *[("danbooru", f"tag_group:{p}", None, "scene", l) for p, l in [
        ("backgrounds", "Background"), ("lighting", "Lighting"), ("locations", "Location"), ("real_world_locations", "Location"),
        ("plant", "Plants"), ("tree", "Plants"), ("flowers", "Flowers"), ("water", "Water"), ("fire", "Fire"),
        ("holidays_and_celebrations", "Occasion"), ("list_of_animals", "Animals"), ("birds", "Animals"), ("cats", "Animals"), ("dogs", "Animals")]],
    ("danbooru", "tag_group:image_composition", r"^(In relation to background|Subject matter)", "scene", "Scene"),
    ("e621", "tag_group:background", None, "scene", "Background"),
    ("e621", "tag_group:settings", None, "scene", "Setting"),
    ("e621", "tag_group:optics", r"Light and Shadow", "scene", "Lighting"),
    # ---------------- style
    ("danbooru", "tag_group:image_composition", r"^(Format|Styles|Techniques|Flaws|Composition|Around the image)", "style", None),
    ("danbooru", "tag_group:visual_aesthetic", None, "style", "Aesthetic"),
    ("danbooru", "tag_group:artistic_license", None, "style", "Style"),
    ("danbooru", "tag_group:face_tags", r"^Drawing styles", "style", "Drawing style"),
    ("e621", "tag_group:art", None, "style", "Medium"),
    ("e621", "tag_group:art_style", None, "style", "Art style"),
    ("e621", "tag_group:layout", None, "style", "Layout"),
]

# explicit tags that the wikis mention only in passing
EXPLICIT = {
    "subject": ["1girl", "2girls", "3girls", "4girls", "5girls", "6+girls", "multiple_girls", "1boy", "2boys", "3boys", "4boys", "5boys", "6+boys",
                "multiple_boys", "1other", "2others", "multiple_others", "solo", "duo", "trio", "group", "no_humans", "male", "female", "girl", "boy",
                "ambiguous_gender", "intersex", "andromorph", "gynomorph", "herm", "maleherm", "futanari", "solo_focus", "zero_pictured"],
    "species": ["anthro", "feral", "humanoid", "taur", "semi-anthro", "human", "kemonomimi_mode"],
    "action": ["hug", "kiss", "holding_hands", "hugging", "cuddling", "headpat", "petting", "carrying", "princess_carry", "fighting", "eating", "drinking", "running", "walking", "dancing", "singing", "reading", "sleeping", "holding", "sex", "masturbation", "licking", "biting"],
    "body": ["tail", "animal_ears", "horns", "wings", "fangs", "claws", "paws", "fur", "scales", "muzzle", "ears", "whiskers", "pawpads", "teeth", "tongue", "tongue_out", "open_mouth", "closed_mouth", "blush", "smile"],
    "scene": ["outdoors", "indoors", "simple_background", "white_background", "detailed_background", "sky", "day", "night", "sunset"],
    "perspective": ["looking_at_viewer", "pov", "from_above", "from_below", "from_side", "from_behind", "upper_body", "full_body", "cowboy_shot",
                    "portrait", "close-up", "three-quarter_view", "front_view", "side_view", "rear_view", "low-angle_view", "high-angle_view"],
}


def norm_label(page, section):
    t = page.replace("tag_group:", "").replace("list_of_", "").replace("_", " ")
    sec = section.split(" › ")[0] if section else ""
    return (sec or t).strip().capitalize()


def main():
    labels, label_ix = [], {}
    def lab(s):
        if s not in label_ix:
            label_ix[s] = len(labels)
            labels.append(s)
        return label_ix[s]

    tags = {}
    site_of = {}
    def claim(tag, bucket, label, site):
        cur = tags.get(tag)
        if cur is None:  # first claim wins; rules are applied from the most specific pages down
            tags[tag] = [PRIO[bucket], lab(label)]
            site_of[tag] = site

    groups = {s: json.loads((DATA / f"{s}_groups.json").read_text()) for s in ("danbooru", "e621")}
    claim_order = ["subject", "perspective", "species", "body", "attire", "pose", "action", "object", "scene", "style"]
    for site, page, sec_re, bucket, label in sorted(RULES, key=lambda r: (claim_order.index(r[3]), r[0] != "danbooru")):
        p = groups[site]["pages"].get(page)
        if not p:
            continue
        for sec in p["sections"]:
            if sec["h"].lower().startswith("see also"):
                continue
            if sec_re and not re.search(sec_re, sec["h"]):
                continue
            for name, _depth in sec["items"]:
                claim(name, bucket, label or norm_label(page, sec["h"]), site)
    for bucket, names in EXPLICIT.items():
        for n in names:
            if n in tags and tags[n][0] == PRIO[bucket] and bucket != "scene":
                continue
            tags[n] = [PRIO[bucket], lab({"subject": "Subject", "species": "Body type", "perspective": "Framing", "action": "Action", "body": "Body", "scene": "Setting"}[bucket])]

    out = {"buckets": BUCKETS, "labels": labels, "tags": tags}
    (DATA / "tag_buckets.json").write_text(json.dumps(out, ensure_ascii=False, separators=(",", ":")))
    counts = {}
    for b, _ in tags.values():
        counts[BUCKETS[b]] = counts.get(BUCKETS[b], 0) + 1
    print(f"{len(tags)} tags classified:", counts)


if __name__ == "__main__":
    main()
