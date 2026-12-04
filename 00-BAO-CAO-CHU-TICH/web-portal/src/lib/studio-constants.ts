// Structured from AI-PHOTO reference architecture for NextAI / Minh Chau Studio AI (Modules 1 & 2)

export interface StudioOptionItem {
  key: string;
  labelVi: string;
  promptEn: string;
}

export interface StudioControlGroupDef {
  id: keyof StudioCustomizations;
  labelVi: string;
  labelEn: string;
  type: "single" | "multiple";
  options: StudioOptionItem[];
}

export interface StudioCustomizations {
  imageType: string;
  pose: string;
  handPose: string;
  handsHoldingObject: string;
  emotion: string;
  makeUpModel: string;
  background: string;
  backgroundImage: string | null;
  weather: string;
  timing: string;
  lighting: string;
  lightingBalance: string;
  neckAccessories: string;
  handAccessories: string;
  footAccessories: string;
  hairAccessories: string[];
  earAccessories: string[];
  sleeveLength: string;
  garmentLength: string;
  decorAccessories: string[];
  hairColor: string;
  hairStyle: string;
  gazeDirection: string;
  cameraAngle: string;
  aspectRatio: string;
  specialEffects: string;
  imageQuality: string[];
  prompt: string;
  materialImage: string | null;
  changeColor: string | null;
}

export const DEFAULT_STUDIO_CUSTOMIZATIONS: StudioCustomizations = {
  imageType: "default",
  pose: "standing",
  handPose: "none",
  handsHoldingObject: "none",
  emotion: "none",
  makeUpModel: "default",
  background: "studio",
  backgroundImage: null,
  weather: "none",
  timing: "none",
  lighting: "studio",
  lightingBalance: "balanced_lighting",
  neckAccessories: "none",
  handAccessories: "none",
  footAccessories: "none",
  hairAccessories: ["none"],
  earAccessories: ["none"],
  sleeveLength: "none",
  garmentLength: "none",
  decorAccessories: ["none"],
  hairColor: "none",
  hairStyle: "none",
  gazeDirection: "looking_at_camera",
  cameraAngle: "eye_level",
  aspectRatio: "ar_3_4",
  specialEffects: "none",
  imageQuality: ["iq_pro_studio_shot", "iq_ultra_detailed"],
  prompt: "",
  materialImage: null,
  changeColor: null,
};

export interface StudioColorSwatch {
  name: string;
  hex: string;
}

export const MINH_CHAU_COLOR_SWATCHES: StudioColorSwatch[] = [
  { name: "Kem Ngà Ivory", hex: "#EDE4D8" },
  { name: "Trắng Ngọc Trai", hex: "#F7F5F0" },
  { name: "Nâu Tây Camel", hex: "#9A7B5C" },
  { name: "Đen Tuyền Noir", hex: "#1E1E22" },
  { name: "Đỏ Rượu Bordeaux", hex: "#7A2331" },
  { name: "Xanh Navy Đậm", hex: "#1F2F4A" },
  { name: "Hồng Phấn Pastel", hex: "#DFC0C4" },
  { name: "Xanh Rêu Olive", hex: "#55614B" },
];

export interface StudioPresetDef {
  id: string;
  name: string;
  subtitle: string;
  patch: Partial<StudioCustomizations>;
}

export const MINH_CHAU_STUDIO_PRESETS: StudioPresetDef[] = [
  {
    id: "lookbook_quiet_luxury",
    name: "Lookbook Quiet Luxury",
    subtitle: "Tràng Tiền Plaza · 3:4 · Ánh sáng giờ vàng",
    patch: {
      imageType: "lookbook",
      pose: "confident_stance",
      handPose: "hands_relaxed_by_sides",
      handsHoldingObject: "handbag",
      emotion: "elegant",
      makeUpModel: "lightly",
      background: "trang_tien_plaza_lobby",
      weather: "light_breeze",
      timing: "afternoon",
      lighting: "golden_hour",
      lightingBalance: "balanced_lighting",
      gazeDirection: "looking_at_camera",
      cameraAngle: "full_shot",
      aspectRatio: "ar_3_4",
      specialEffects: "bokeh",
      imageQuality: ["iq_8k_editorial", "iq_ultra_detailed", "iq_shallow_dof"],
    },
  },
  {
    id: "ecommerce_studio",
    name: "Ảnh Sàn TMĐT / Website",
    subtitle: "Phông trắng studio · Sắc nét chuẩn form",
    patch: {
      imageType: "catalog_ecommerce_shot",
      pose: "standing_straight",
      handPose: "hands_relaxed_by_sides",
      handsHoldingObject: "none",
      emotion: "smiling",
      makeUpModel: "lightly",
      background: "white_photo_backdrop",
      weather: "none",
      timing: "none",
      lighting: "studio",
      lightingBalance: "high_key_lighting",
      gazeDirection: "looking_at_camera",
      cameraAngle: "full_shot",
      aspectRatio: "ar_3_4",
      specialEffects: "none",
      imageQuality: ["iq_pro_studio_shot", "iq_commercial_photography", "iq_razor_sharp"],
    },
  },
  {
    id: "hanoi_street_style",
    name: "Street Style Hà Nội",
    subtitle: "Phố Phan Đình Phùng · Tự nhiên sang trọng",
    patch: {
      imageType: "street_style",
      pose: "walking",
      handPose: "holding_an_accessory",
      handsHoldingObject: "handbag",
      emotion: "confident",
      makeUpModel: "softer",
      background: "phan_dinh_phung_street",
      weather: "autumn",
      timing: "morning",
      lighting: "natural",
      lightingBalance: "balanced_exposure",
      gazeDirection: "looking_at_camera",
      cameraAngle: "eye_level",
      aspectRatio: "ar_3_4",
      specialEffects: "bokeh",
      imageQuality: ["iq_sony_a7r_iv", "iq_85mm_f1_4", "iq_hyper_realistic"],
    },
  },
  {
    id: "meta_ads_vertical",
    name: "Ảnh Chạy Ads 9:16",
    subtitle: "Reels / TikTok / Story · Sảnh khách sạn 5 sao",
    patch: {
      imageType: "high_fashion_shot",
      pose: "three_quarter_angle",
      handPose: "one_hand_on_waist",
      handsHoldingObject: "none",
      emotion: "confident",
      makeUpModel: "lightly",
      background: "hotel_lobby",
      weather: "none",
      timing: "afternoon",
      lighting: "soft",
      lightingBalance: "balanced_lighting",
      gazeDirection: "looking_at_camera",
      cameraAngle: "medium_distance",
      aspectRatio: "ar_9_16",
      specialEffects: "rim_light_edge_light",
      imageQuality: ["iq_commercial_photography", "iq_8k_editorial", "iq_razor_sharp"],
    },
  },
];

export const MAX_NEW_MODEL_IMAGES = 8;
export const MAX_CONCEPT_COUNT = 8;

export const STUDIO_CONCEPT_STYLES = [
  {
    id: "editorial_minimal",
    labelVi: "Cao cấp tối giản (High-Fashion Editorial)",
    promptEn: "Generate a clean, minimalist, high-fashion editorial lookbook photograph with refined luxury polish.",
  },
  {
    id: "cinematic_dramatic",
    labelVi: "Điện ảnh sang trọng (Cinematic Luxury)",
    promptEn: "Create a cinematic, dramatic high-fashion campaign shot with refined lighting and natural depth of field.",
  },
  {
    id: "street_vibrant",
    labelVi: "Thời trang sống động (Modern Street Style)",
    promptEn: "Design a crisp, vibrant, modern street-style fashion photograph with dynamic natural movement and sharp fabric detail.",
  },
  {
    id: "vintage_film",
    labelVi: "Phim cổ điển (Timeless Vintage Film)",
    promptEn: "Produce a timeless fashion photograph with a refined vintage nostalgic film aesthetic and warm highlights.",
  },
  {
    id: "catalog_clean",
    labelVi: "Lookbook chuẩn form (Commercial Studio)",
    promptEn: "Capture a crisp commercial fashion lookbook photograph highlighting exact garment fit, seams, drape, and fabric texture with balanced lighting.",
  },
  {
    id: "soft_daylight",
    labelVi: "Ánh sáng tự nhiên mềm (Soft Daylight Portrait)",
    promptEn: "Render an airy, soft natural daylight fashion photograph with gentle highlights, refined skin tones, and effortless Quiet Luxury elegance.",
  },
  {
    id: "magazine_cover",
    labelVi: "Bìa tạp chí thời trang (Magazine Cover)",
    promptEn: "Compose a striking luxury magazine-cover quality fashion photograph with strong editorial framing, sharp focus, and sophisticated color grading.",
  },
  {
    id: "runway_motion",
    labelVi: "Sải bước năng động (Runway & Motion)",
    promptEn: "Capture an elegant mid-stride fashion photograph with subtle natural fabric movement, crisp focus on outfit construction, and high-end luxury ambiance.",
  },
] as const;

export const STUDIO_CONTROL_GROUPS: StudioControlGroupDef[] = [
  {
    "id": "imageType",
    "labelVi": "Loại Ảnh",
    "labelEn": "Image Type",
    "type": "single",
    "options": [
      {
        "key": "random",
        "labelVi": "Ngẫu Nhiên",
        "promptEn": "Random"
      },
      {
        "key": "default",
        "labelVi": "Mặc Định",
        "promptEn": "Default"
      },
      {
        "key": "portrait",
        "labelVi": "Chân Dung",
        "promptEn": "Portrait"
      },
      {
        "key": "full_body",
        "labelVi": "Toàn Thân",
        "promptEn": "Full body"
      },
      {
        "key": "street_style",
        "labelVi": "Phong Cách Đường Phố",
        "promptEn": "Street style"
      },
      {
        "key": "lookbook",
        "labelVi": "Lookbook",
        "promptEn": "Lookbook"
      },
      {
        "key": "studio",
        "labelVi": "Studio",
        "promptEn": "Studio"
      },
      {
        "key": "close_up",
        "labelVi": "Cận Cảnh",
        "promptEn": "Close-up"
      },
      {
        "key": "medium_shot_half_body",
        "labelVi": "Trung Cảnh / Nửa Thân",
        "promptEn": "Medium shot / Half body"
      },
      {
        "key": "three_quarter_shot",
        "labelVi": "Cảnh 3/4 (3/4 Thân)",
        "promptEn": "Three-quarter shot (3/4 body)"
      },
      {
        "key": "detail_shot",
        "labelVi": "Ảnh Chi Tiết",
        "promptEn": "Detail shot"
      },
      {
        "key": "flat_lay",
        "labelVi": "Flat Lay",
        "promptEn": "Flat lay"
      },
      {
        "key": "editorial_shot",
        "labelVi": "Ảnh Biên Tập",
        "promptEn": "Editorial shot"
      },
      {
        "key": "catalog_ecommerce_shot",
        "labelVi": "Ảnh Danh Mục / TMĐT",
        "promptEn": "Catalog / E-commerce shot"
      },
      {
        "key": "runway_shot",
        "labelVi": "Ảnh Sàn Diễn",
        "promptEn": "Runway shot"
      },
      {
        "key": "candid_shot",
        "labelVi": "Ảnh Tự Nhiên",
        "promptEn": "Candid shot"
      },
      {
        "key": "high_fashion_shot",
        "labelVi": "Ảnh Thời Trang Cao Cấp",
        "promptEn": "High fashion shot"
      },
      {
        "key": "lifestyle_shot",
        "labelVi": "Ảnh Đời Thường",
        "promptEn": "Lifestyle shot"
      },
      {
        "key": "cinematic_shot",
        "labelVi": "Ảnh Điện Ảnh",
        "promptEn": "Cinematic shot"
      },
      {
        "key": "monochrome_bw_shot",
        "labelVi": "Ảnh Đơn Sắc / Đen Trắng",
        "promptEn": "Monochrome / Black & White shot"
      },
      {
        "key": "avant_garde_shot",
        "labelVi": "Ảnh Tiên Phong",
        "promptEn": "Avant-garde shot"
      },
      {
        "key": "none",
        "labelVi": "Không Có",
        "promptEn": "None"
      }
    ]
  },
  {
    "id": "pose",
    "labelVi": "Tư Thế",
    "labelEn": "Pose",
    "type": "single",
    "options": [
      {
        "key": "standing_straight",
        "labelVi": "Đứng Thẳng",
        "promptEn": "Standing straight"
      },
      {
        "key": "standing",
        "labelVi": "Đứng",
        "promptEn": "Standing"
      },
      {
        "key": "walking",
        "labelVi": "Đi Bộ",
        "promptEn": "Walking"
      },
      {
        "key": "running",
        "labelVi": "Chạy",
        "promptEn": "Running"
      },
      {
        "key": "sitting",
        "labelVi": "Ngồi",
        "promptEn": "Sitting"
      },
      {
        "key": "sitting_straight",
        "labelVi": "Ngồi Thẳng",
        "promptEn": "Sitting straight"
      },
      {
        "key": "one_leg_over_bench",
        "labelVi": "Một Chân Gác Lên Ghế",
        "promptEn": "One leg over bench/chair"
      },
      {
        "key": "side_sitting",
        "labelVi": "Ngồi Nghiêng",
        "promptEn": "Side sitting"
      },
      {
        "key": "ground_sitting",
        "labelVi": "Ngồi Bệt",
        "promptEn": "Ground sitting"
      },
      {
        "key": "reclining_pose",
        "labelVi": "Tư Thể Ngả Người",
        "promptEn": "Reclining pose"
      },
      {
        "key": "bent_knees",
        "labelVi": "Gập Gối",
        "promptEn": "Bent knees"
      },
      {
        "key": "one_leg_extended_one_bent",
        "labelVi": "Một Chân Duỗi, Một Chân Co",
        "promptEn": "One leg extended, one bent"
      },
      {
        "key": "leg_pop",
        "labelVi": "Nhón Chân",
        "promptEn": "Leg pop"
      },
      {
        "key": "high_knee",
        "labelVi": "Nâng Cao Gối",
        "promptEn": "High knee"
      },
      {
        "key": "overlapping_legs",
        "labelVi": "Chân Vắt Chéo",
        "promptEn": "Overlapping legs"
      },
      {
        "key": "wide_stance",
        "labelVi": "Đứng Dạng Chân",
        "promptEn": "Wide stance"
      },
      {
        "key": "legs_together_tiptoe",
        "labelVi": "Chụm Chân Kiễng Gót",
        "promptEn": "Legs together tiptoe"
      },
      {
        "key": "leaning",
        "labelVi": "Dựa Người",
        "promptEn": "Leaning"
      },
      {
        "key": "crossed_legs",
        "labelVi": "Vắt Chéo Chân",
        "promptEn": "Crossed legs"
      },
      {
        "key": "weight_on_one_leg",
        "labelVi": "Trụ Một Chân",
        "promptEn": "Weight on one leg"
      },
      {
        "key": "crossed_legs_standing",
        "labelVi": "Đứng Vắt Chéo Chân",
        "promptEn": "Crossed legs standing"
      },
      {
        "key": "lying_down",
        "labelVi": "Nằm",
        "promptEn": "Lying down"
      },
      {
        "key": "crouching_squatting",
        "labelVi": "Tư Thể Ngồi Xổm",
        "promptEn": "Crouching / Squatting pose"
      },
      {
        "key": "hands_over_head",
        "labelVi": "Tay Qua Đầu",
        "promptEn": "hands over head"
      },
      {
        "key": "one_hand_over_head",
        "labelVi": "Một Tay Qua Đầu",
        "promptEn": "one hands over head"
      },
      {
        "key": "stand_in_front_of_mirror",
        "labelVi": "Đứng Trước Gương",
        "promptEn": "stand in front of the mirror"
      },
      {
        "key": "stretching_pose",
        "labelVi": "Tư Thể Vươn Vai",
        "promptEn": "Stretching pose"
      },
      {
        "key": "mid_step",
        "labelVi": "Giữa Bước Đi",
        "promptEn": "Mid-step"
      },
      {
        "key": "dynamic",
        "labelVi": "Năng Động",
        "promptEn": "Dynamic"
      },
      {
        "key": "dynamic_stride",
        "labelVi": "Sải Bước Năng Động",
        "promptEn": "Dynamic stride"
      },
      {
        "key": "jumping",
        "labelVi": "Nhảy",
        "promptEn": "jumping"
      },
      {
        "key": "turning",
        "labelVi": "Xoay Người",
        "promptEn": "Turning"
      },
      {
        "key": "spin",
        "labelVi": "Xoay Vòng",
        "promptEn": "spin"
      },
      {
        "key": "casual_feminine_leg_cross",
        "labelVi": "Vắt Chân Nữ Tính",
        "promptEn": "casual feminine leg cross"
      },
      {
        "key": "one_leg_slightly_forward",
        "labelVi": "Một Chân Hơi Bước Tới",
        "promptEn": "One leg slightly forward"
      },
      {
        "key": "one_leg_bent",
        "labelVi": "Một Chân Co",
        "promptEn": "One leg bent"
      },
      {
        "key": "lean_against_the_wall",
        "labelVi": "Dựa Vào Tường",
        "promptEn": "lean against the wall"
      },
      {
        "key": "based_on",
        "labelVi": "Dựa Trên",
        "promptEn": "based on"
      },
      {
        "key": "based",
        "labelVi": "Dựa",
        "promptEn": "based"
      },
      {
        "key": "lying_on_back",
        "labelVi": "Nằm Ngửa",
        "promptEn": "Lying on the Back"
      },
      {
        "key": "hands_relaxed",
        "labelVi": "Tay Thả Lỏng",
        "promptEn": "hands relaxed"
      },
      {
        "key": "hands_clasped_in_front",
        "labelVi": "Tay Đan Nhẹ Phía Trước",
        "promptEn": "Hands gently clasped in front of body"
      },
      {
        "key": "relaxed_pose",
        "labelVi": "Tư Thể Thư Giãn",
        "promptEn": "Relaxed Pose"
      },
      {
        "key": "crossed_legs_relaxed_arms",
        "labelVi": "Chân Vắt Chéo, Tay Thả Lỏng",
        "promptEn": "Crossed legs with relaxed arms"
      },
      {
        "key": "hands_framing_face",
        "labelVi": "Tay Tạo Khung Cho Mặt",
        "promptEn": "Hands Framing the Face"
      },
      {
        "key": "three_quarter_angle",
        "labelVi": "Góc 3/4",
        "promptEn": "3/4 angle"
      },
      {
        "key": "one_hand_on_waist",
        "labelVi": "Một Tay Chống Hông",
        "promptEn": "one hand on waist"
      },
      {
        "key": "confident_stance",
        "labelVi": "Dáng Tự Tin",
        "promptEn": "confident stance"
      },
      {
        "key": "holding_lapel",
        "labelVi": "Giữ Nhẹ Ve Áo",
        "promptEn": "Holding the lapel of blazer slightly"
      },
      {
        "key": "one_knee_bent",
        "labelVi": "Một Gối Co",
        "promptEn": "One Knee Bent"
      },
      {
        "key": "hair_spread_out",
        "labelVi": "Tóc Xõa Tung",
        "promptEn": "Hair Spread Out"
      },
      {
        "key": "propped_on_elbows",
        "labelVi": "Chống Khuỷu Tay",
        "promptEn": "Propped on Elbows"
      },
      {
        "key": "looking_back_over_shoulder",
        "labelVi": "Nhìn Qua Vai",
        "promptEn": "Looking Back Over Shoulder"
      },
      {
        "key": "legs_bent_upward",
        "labelVi": "Chân Co Lên",
        "promptEn": "Legs Bent Upward"
      },
      {
        "key": "classic_side_pose",
        "labelVi": "Tư Thể Nghiêng Cổ Điển",
        "promptEn": "Classic Side Pose"
      },
      {
        "key": "hand_on_face_neck",
        "labelVi": "Tay Đặt Lên Mặt/Cổ",
        "promptEn": "Hand on Face / Neck"
      },
      {
        "key": "curled_pose",
        "labelVi": "Tư Thể Cuộn Người",
        "promptEn": "Curled Pose"
      },
      {
        "key": "supported_by_arm",
        "labelVi": "Chống Tay",
        "promptEn": "Supported by Arm"
      },
      {
        "key": "on_sofa_chaise",
        "labelVi": "Trên Sofa / Ghế Dài",
        "promptEn": "On the Sofa / Chaise"
      },
      {
        "key": "crossed_legs_recline",
        "labelVi": "Nằm Vắt Chéo Chân",
        "promptEn": "Crossed Legs Recline"
      },
      {
        "key": "diagonal_body_line",
        "labelVi": "Đường Chéo Cơ Thể",
        "promptEn": "Diagonal Body Line"
      },
      {
        "key": "upside_down_pose",
        "labelVi": "Tư Thể Lộn Ngược",
        "promptEn": "Upside Down Pose"
      },
      {
        "key": "floor_fashion_pose",
        "labelVi": "Tạo Dáng Trên Sàn",
        "promptEn": "Floor Fashion Pose"
      },
      {
        "key": "group_lying_pose",
        "labelVi": "Tư Thể Nằm Nhóm",
        "promptEn": "Group Lying Pose"
      },
      {
        "key": "starfish",
        "labelVi": "Sao Biển",
        "promptEn": "Starfish"
      },
      {
        "key": "soldier",
        "labelVi": "Người Lính",
        "promptEn": "Soldier"
      },
      {
        "key": "prone_position",
        "labelVi": "Nằm Sấp",
        "promptEn": "Prone Position"
      },
      {
        "key": "side_sleeping",
        "labelVi": "Nằm Nghiêng",
        "promptEn": "Side Sleeping"
      },
      {
        "key": "fetal_position",
        "labelVi": "Tư Thể Bào Thai",
        "promptEn": "Fetal Position"
      },
      {
        "key": "log_position",
        "labelVi": "Tư Thể Khúc Gỗ",
        "promptEn": "Log Position"
      },
      {
        "key": "yearner_position",
        "labelVi": "Tư Thể Khao Khát",
        "promptEn": "Yearner Position"
      },
      {
        "key": "reclined_semi_fowler",
        "labelVi": "Nửa Nằm Nửa Ngồi",
        "promptEn": "Reclined / Semi-Fowler"
      },
      {
        "key": "spooning",
        "labelVi": "Tư Thể Úp Thìa",
        "promptEn": "Spooning"
      },
      {
        "key": "tangled_position",
        "labelVi": "Tư Thể Quấn Lấy Nhau",
        "promptEn": "Tangled Position"
      },
      {
        "key": "couple_face_to_face",
        "labelVi": "Cặp Đôi Mặt Đối Mặt",
        "promptEn": "Couple Face-to-Face"
      },
      {
        "key": "lying_on_stomach_legs_bent",
        "labelVi": "Nằm Sấp, Chân Co Lên",
        "promptEn": "lying on stomach, legs bent upward"
      },
      {
        "key": "lying_on_side_facing_window",
        "labelVi": "Nằm Nghiêng Nhìn Ra Cửa Sổ",
        "promptEn": "lying on her side, facing the window"
      },
      {
        "key": "lying_on_stomach_chin_on_hand",
        "labelVi": "Nằm Sấp, Tay Chống Cằm",
        "promptEn": "lying on stomach with legs stretched, chin resting on hand"
      },
      {
        "key": "kneeling_on_bed_tying_hair",
        "labelVi": "Quỳ Trên Giường Buộc Tóc",
        "promptEn": "kneeling on bed, tying her hair"
      },
      {
        "key": "lying_on_back_hand_covering_eyes",
        "labelVi": "Nằm Ngửa, Tay Che Mắt",
        "promptEn": "lying on back, hand covering eyes"
      },
      {
        "key": "wrapped_in_sheets_sitting_with_breakfast",
        "labelVi": "Quấn Chăn Ngồi Ăn Sáng Trên Giường",
        "promptEn": "wrapped in sheets, sitting with breakfast on bed"
      },
      {
        "key": "lying_on_side_with_flowers",
        "labelVi": "Nằm Nghiêng Bên Hoa",
        "promptEn": "lying on her side with flowers around"
      },
      {
        "key": "lying_on_stomach_with_camera",
        "labelVi": "Nằm Sấp Cầm Máy Ảnh",
        "promptEn": "lying on stomach with camera in hand"
      },
      {
        "key": "reclining_upright_on_bed_in_red_dress",
        "labelVi": "Tựa Người Trên Giường Trong Váy Đỏ",
        "promptEn": "reclining upright on bed in red dress"
      },
      {
        "key": "side_lying_with_book_and_flowers",
        "labelVi": "Nằm Nghiêng Với Sách Và Hoa",
        "promptEn": "side-lying with book and flowers"
      },
      {
        "key": "wake_up_on_bed",
        "labelVi": "Thức Dậy Trên Giường",
        "promptEn": "wake up, on the bed"
      },
      {
        "key": "none",
        "labelVi": "Không Có",
        "promptEn": "None"
      }
    ]
  },
  {
    "id": "handPose",
    "labelVi": "Tư Thế Tay",
    "labelEn": "Hand Pose",
    "type": "single",
    "options": [
      {
        "key": "arms_crossed",
        "labelVi": "Khoanh Tay",
        "promptEn": "Arms crossed"
      },
      {
        "key": "hands_on_hips",
        "labelVi": "Chống Hông",
        "promptEn": "Hands on hips"
      },
      {
        "key": "hands_in_pockets",
        "labelVi": "Đút Tay Túi Quần",
        "promptEn": "Hands in pockets"
      },
      {
        "key": "one_hand_up_waving",
        "labelVi": "Một Tay Giơ Lên / Vẫy",
        "promptEn": "One hand up / waving"
      },
      {
        "key": "hands_behind_back",
        "labelVi": "Tay Sau Lưng",
        "promptEn": "Hands behind back"
      },
      {
        "key": "hands_touching_face_hair_neck_mouth",
        "labelVi": "Tay Chạm Mặt / Tóc / Cổ / Miệng",
        "promptEn": "Hands touching face / hair / neck / mouth"
      },
      {
        "key": "swinging_hands",
        "labelVi": "Vung Tay",
        "promptEn": "Swinging hands"
      },
      {
        "key": "selfie",
        "labelVi": "Tự Sướng",
        "promptEn": "Selfie"
      },
      {
        "key": "hands_holding_object",
        "labelVi": "Tay Cầm Đồ Vật",
        "promptEn": "Hands holding object"
      },
      {
        "key": "hands_relaxed_by_sides",
        "labelVi": "Tay Thả Lỏng Hai Bên",
        "promptEn": "Hands relaxed by the sides"
      },
      {
        "key": "holding_an_accessory",
        "labelVi": "Cầm Phụ Kiện",
        "promptEn": "Holding an accessory"
      },
      {
        "key": "hand_through_hair",
        "labelVi": "Luồn Tay Vào Tóc",
        "promptEn": "Hand through the hair"
      },
      {
        "key": "hand_on_furniture_wall",
        "labelVi": "Tay Vịn Đồ Đạc/Tường",
        "promptEn": "Hand on furniture/wall"
      },
      {
        "key": "hand_under_chin_covering_mouth",
        "labelVi": "Tay Chống Cằm / Che Miệng",
        "promptEn": "Hand under chin / covering mouth"
      },
      {
        "key": "hand_wave_shielding_light",
        "labelVi": "Vẫy Tay / Che Nắng",
        "promptEn": "Hand wave / shielding light"
      },
      {
        "key": "hands_framing_body",
        "labelVi": "Tay Tạo Khung Cơ Thể",
        "promptEn": "Hands framing the body"
      },
      {
        "key": "hands_on_collar_adjusting_clothes",
        "labelVi": "Tay Trên Cổ Áo / Chỉnh Trang Phục",
        "promptEn": "Hands on collar or adjusting clothes"
      },
      {
        "key": "hands_on_lap",
        "labelVi": "Tay Trên Đùi",
        "promptEn": "Hands on lap"
      },
      {
        "key": "hand_on_shoulder",
        "labelVi": "Tay Trên Vai",
        "promptEn": "Hand on shoulder"
      },
      {
        "key": "hands_in_motion",
        "labelVi": "Tay Chuyển Động",
        "promptEn": "Hands in motion"
      },
      {
        "key": "one_hand_up_one_down",
        "labelVi": "Một Tay Lên, Một Tay Xuống",
        "promptEn": "One hand up, one down"
      },
      {
        "key": "hands_covering_eyes_peekaboo",
        "labelVi": "Tay Che Mắt / Ú Òa",
        "promptEn": "Hands covering eyes / peek-a-boo"
      },
      {
        "key": "hands_elegantly_curved",
        "labelVi": "Tay Cong Thanh Lịch",
        "promptEn": "Hands elegantly curved"
      },
      {
        "key": "none",
        "labelVi": "Không Có",
        "promptEn": "None"
      }
    ]
  },
  {
    "id": "handsHoldingObject",
    "labelVi": "Vật Cầm Tay",
    "labelEn": "Hands holding Object",
    "type": "single",
    "options": [
      {
        "key": "random",
        "labelVi": "Ngẫu Nhiên",
        "promptEn": "Random"
      },
      {
        "key": "handbag",
        "labelVi": "Túi Xách",
        "promptEn": "Handbag"
      },
      {
        "key": "sunglasses",
        "labelVi": "Kính Râm",
        "promptEn": "sunglasses"
      },
      {
        "key": "hat",
        "labelVi": "Mũ",
        "promptEn": "hat"
      },
      {
        "key": "cap",
        "labelVi": "Mũ Lưỡi Trai",
        "promptEn": "cap"
      },
      {
        "key": "jewelry",
        "labelVi": "Trang Sức",
        "promptEn": "jewelry"
      },
      {
        "key": "cups",
        "labelVi": "Cốc",
        "promptEn": "cups"
      },
      {
        "key": "phones",
        "labelVi": "Điện Thoại",
        "promptEn": "phones"
      },
      {
        "key": "books",
        "labelVi": "Sách",
        "promptEn": "books"
      },
      {
        "key": "bags",
        "labelVi": "Túi",
        "promptEn": "bags"
      },
      {
        "key": "cake",
        "labelVi": "Bánh Ngọt",
        "promptEn": "cake"
      },
      {
        "key": "coffee_cup",
        "labelVi": "Cốc Cà Phê",
        "promptEn": "coffee cup"
      },
      {
        "key": "trung_nguyen_coffee_cup",
        "labelVi": "Cốc Cà Phê Trung Nguyên",
        "promptEn": "Trung Nguyen coffee cup"
      },
      {
        "key": "starbucks_coffee_cup",
        "labelVi": "Cốc Cà Phê Starbucks",
        "promptEn": "Starbucks coffee cup"
      },
      {
        "key": "flower",
        "labelVi": "Hoa",
        "promptEn": "flower"
      },
      {
        "key": "bouquet",
        "labelVi": "Bó Hoa",
        "promptEn": "bouquet"
      },
      {
        "key": "chocolate",
        "labelVi": "Sô Cô La",
        "promptEn": "chocolate"
      },
      {
        "key": "fruit",
        "labelVi": "Trái Cây",
        "promptEn": "fruit"
      },
      {
        "key": "leather_wallet",
        "labelVi": "Ví Da",
        "promptEn": "leather wallet"
      },
      {
        "key": "umbrella",
        "labelVi": "Ô",
        "promptEn": "Umbrella"
      },
      {
        "key": "selfie",
        "labelVi": "Tự Sướng",
        "promptEn": "Selfie"
      },
      {
        "key": "spin",
        "labelVi": "Xoay Vòng",
        "promptEn": "spin"
      },
      {
        "key": "plate",
        "labelVi": "Đĩa",
        "promptEn": "plate"
      },
      {
        "key": "spoon",
        "labelVi": "Thìa",
        "promptEn": "spoon"
      },
      {
        "key": "teddy_bear",
        "labelVi": "Gấu Bông",
        "promptEn": "teddy bear"
      },
      {
        "key": "pillow",
        "labelVi": "Gối",
        "promptEn": "pillow"
      },
      {
        "key": "long_body_pillow",
        "labelVi": "Gối Ôm",
        "promptEn": "long body pillow"
      },
      {
        "key": "reading_book",
        "labelVi": "Đọc Sách",
        "promptEn": "reading book"
      },
      {
        "key": "one_book",
        "labelVi": "Một Quyển Sách",
        "promptEn": "onebook"
      },
      {
        "key": "magazine",
        "labelVi": "Tạp Chí",
        "promptEn": "magazine"
      },
      {
        "key": "fashion_magazine",
        "labelVi": "Tạp Chí Thời Trang",
        "promptEn": "fashion magazine"
      },
      {
        "key": "newspaper",
        "labelVi": "Báo",
        "promptEn": "newspaper"
      },
      {
        "key": "none",
        "labelVi": "Không Có",
        "promptEn": "None"
      }
    ]
  },
  {
    "id": "emotion",
    "labelVi": "Cảm Xúc",
    "labelEn": "Emotion",
    "type": "single",
    "options": [
      {
        "key": "fresh",
        "labelVi": "Tươi Mới",
        "promptEn": "Fresh"
      },
      {
        "key": "casual",
        "labelVi": "Thoải Mái",
        "promptEn": "Casual"
      },
      {
        "key": "power_pose",
        "labelVi": "Tư Thể Quyền Lực",
        "promptEn": "Power pose"
      },
      {
        "key": "romantic",
        "labelVi": "Lãng Mạn",
        "promptEn": "Romantic"
      },
      {
        "key": "playful",
        "labelVi": "Tinh Nghịch",
        "promptEn": "Playful"
      },
      {
        "key": "dynamic_action",
        "labelVi": "Hành Động",
        "promptEn": "Dynamic action"
      },
      {
        "key": "elegant",
        "labelVi": "Thanh Lịch",
        "promptEn": "Elegant"
      },
      {
        "key": "neutral",
        "labelVi": "Trung Tính",
        "promptEn": "Neutral"
      },
      {
        "key": "relaxed",
        "labelVi": "Thư Giãn",
        "promptEn": "Relaxed"
      },
      {
        "key": "blank_face",
        "labelVi": "Mặt Vô Cảm",
        "promptEn": "Blank face"
      },
      {
        "key": "serious",
        "labelVi": "Nghiêm Túc",
        "promptEn": "Serious"
      },
      {
        "key": "smiling",
        "labelVi": "Mỉm Cười",
        "promptEn": "Smiling"
      },
      {
        "key": "big_smile_laughing",
        "labelVi": "Cười Tươi / Cười Lớn",
        "promptEn": "Big smile / Laughing"
      },
      {
        "key": "flirty_charming",
        "labelVi": "Tán Tỉnh / Duyên Dáng",
        "promptEn": "Flirty / Charming"
      },
      {
        "key": "confident",
        "labelVi": "Tự Tin",
        "promptEn": "Confident"
      },
      {
        "key": "joyful_excited",
        "labelVi": "Vui Vẻ / Hào Hứng",
        "promptEn": "Joyful / Excited"
      },
      {
        "key": "fierce_intense",
        "labelVi": "Mãnh Liệt / Dữ Dội",
        "promptEn": "Fierce / Intense"
      },
      {
        "key": "proud",
        "labelVi": "Tự Hào",
        "promptEn": "Proud"
      },
      {
        "key": "determined",
        "labelVi": "Quyết Tâm",
        "promptEn": "Determined"
      },
      {
        "key": "dominant_powerful",
        "labelVi": "Áp Đảo / Quyền Lực",
        "promptEn": "Dominant / Powerful"
      },
      {
        "key": "surprised",
        "labelVi": "Ngạc Nhiên",
        "promptEn": "Surprised"
      },
      {
        "key": "shocked",
        "labelVi": "Sốc",
        "promptEn": "Shocked"
      },
      {
        "key": "curious",
        "labelVi": "Tò Mò",
        "promptEn": "Curious"
      },
      {
        "key": "confused",
        "labelVi": "Bối Rối",
        "promptEn": "Confused"
      },
      {
        "key": "loving",
        "labelVi": "Yêu Thương",
        "promptEn": "Loving"
      },
      {
        "key": "gentle",
        "labelVi": "Dịu Dàng",
        "promptEn": "Gentle"
      },
      {
        "key": "dreamy",
        "labelVi": "Mơ Màng",
        "promptEn": "Dreamy"
      },
      {
        "key": "seductive",
        "labelVi": "Quyến Rũ",
        "promptEn": "Seductive"
      },
      {
        "key": "affectionate",
        "labelVi": "Âu Yếm",
        "promptEn": "Affectionate"
      },
      {
        "key": "angry",
        "labelVi": "Tức Giận",
        "promptEn": "Angry"
      },
      {
        "key": "disgusted",
        "labelVi": "Chán Ghét",
        "promptEn": "Disgusted"
      },
      {
        "key": "fearful",
        "labelVi": "Sợ Hãi",
        "promptEn": "Fearful"
      },
      {
        "key": "anxious",
        "labelVi": "Lo Lắng",
        "promptEn": "Anxious"
      },
      {
        "key": "crying_tears",
        "labelVi": "Khóc / Rơi Lệ",
        "promptEn": "Crying / Tears"
      },
      {
        "key": "desperate",
        "labelVi": "Tuyệt Vọng",
        "promptEn": "Desperate"
      },
      {
        "key": "sad",
        "labelVi": "Buồn",
        "promptEn": "Sad"
      },
      {
        "key": "melancholy",
        "labelVi": "U Sầu",
        "promptEn": "Melancholy"
      },
      {
        "key": "lonely",
        "labelVi": "Cô Đơn",
        "promptEn": "Lonely"
      },
      {
        "key": "pensive",
        "labelVi": "Trầm Tư",
        "promptEn": "Pensive"
      },
      {
        "key": "tired_weary",
        "labelVi": "Mệt Mỏi",
        "promptEn": "Tired / Weary"
      },
      {
        "key": "none",
        "labelVi": "Không Có",
        "promptEn": "None"
      }
    ]
  },
  {
    "id": "makeUpModel",
    "labelVi": "Phong Cách Trang Điểm",
    "labelEn": "Make Up Model",
    "type": "single",
    "options": [
      {
        "key": "default",
        "labelVi": "Mặc Định",
        "promptEn": "Default"
      },
      {
        "key": "random",
        "labelVi": "Ngẫu Nhiên",
        "promptEn": "Random"
      },
      {
        "key": "lightly",
        "labelVi": "Trang Điểm Nhẹ",
        "promptEn": "lightly"
      },
      {
        "key": "softer",
        "labelVi": "Trang Điểm Mềm Mại",
        "promptEn": "softer"
      },
      {
        "key": "dark",
        "labelVi": "Trang Điểm Đậm",
        "promptEn": "dark"
      },
      {
        "key": "pink_lips",
        "labelVi": "Môi Hồng",
        "promptEn": "pink lips"
      },
      {
        "key": "red_lips",
        "labelVi": "Môi Đỏ",
        "promptEn": "red lips"
      },
      {
        "key": "blush",
        "labelVi": "Má Hồng",
        "promptEn": "blush"
      },
      {
        "key": "white_pink_skin",
        "labelVi": "Da Trắng Hồng",
        "promptEn": "white pink skin"
      },
      {
        "key": "rosy_face",
        "labelVi": "Mặt Hồng Hào",
        "promptEn": "rosy face"
      },
      {
        "key": "makeup_fair_skin",
        "labelVi": "Da Trắng: Má Hồng Đào, Môi Hồng/Nude",
        "promptEn": "soft peach blush, pink/nude lips, avoid overly dark contour.Olive/medium skin"
      },
      {
        "key": "makeup_olive_skin",
        "labelVi": "Da Olive: Highlight Vàng, Môi San Hô",
        "promptEn": "gold highlighter, coral or warm lip shades, bronze eyeshadows.Tan skin"
      },
      {
        "key": "makeup_tan_skin",
        "labelVi": "Da Ngăm: Mắt Đồng, Môi Đỏ Gạch",
        "promptEn": "warm copper eyes, berry or brick lipstick, golden shimmer.Dark skin"
      },
      {
        "key": "makeup_dark_skin",
        "labelVi": "Da Sẫm Màu: Tông Đá Quý, Môi Mận",
        "promptEn": "bold jewel tones (emerald, sapphire, ruby), deep red or plum lips, gold/bronze highlights."
      },
      {
        "key": "none",
        "labelVi": "Không Có",
        "promptEn": "None"
      }
    ]
  },
  {
    "id": "background",
    "labelVi": "Bối Cảnh",
    "labelEn": "Background",
    "type": "single",
    "options": [
      {
        "key": "random",
        "labelVi": "Ngẫu Nhiên",
        "promptEn": "Random"
      },
      {
        "key": "my_home",
        "labelVi": "Nhà Tôi",
        "promptEn": "my home"
      },
      {
        "key": "restaurant",
        "labelVi": "Nhà Hàng",
        "promptEn": "Restaurant"
      },
      {
        "key": "resort",
        "labelVi": "Khu Nghỉ Dưỡng",
        "promptEn": "resort"
      },
      {
        "key": "coffee_house",
        "labelVi": "Quán Cà Phê",
        "promptEn": "coffee house"
      },
      {
        "key": "in_front_of_cafe",
        "labelVi": "Trước Quán Cà Phê",
        "promptEn": "in front of the cafe"
      },
      {
        "key": "in_front_of_coffee_house",
        "labelVi": "Trước Tiệm Cà Phê",
        "promptEn": "in front of coffee house"
      },
      {
        "key": "in_front_of_cafe_bar",
        "labelVi": "Trước Quầy Bar Cà Phê",
        "promptEn": "in front of the cafe bar"
      },
      {
        "key": "in_front_of_reception_desk",
        "labelVi": "Trước Quầy Lễ Tân",
        "promptEn": "in front of the reception desk"
      },
      {
        "key": "street_corner",
        "labelVi": "Góc Phố",
        "promptEn": "street corner"
      },
      {
        "key": "walking_street",
        "labelVi": "Phố Đi Bộ",
        "promptEn": "walking street"
      },
      {
        "key": "sidewalk",
        "labelVi": "Vỉa Hè",
        "promptEn": "sidewalk"
      },
      {
        "key": "my_office",
        "labelVi": "Văn Phòng Của Tôi",
        "promptEn": "my office"
      },
      {
        "key": "secretary_office",
        "labelVi": "Văn Phòng Thư Ký",
        "promptEn": "secretary's office"
      },
      {
        "key": "director_office",
        "labelVi": "Văn Phòng Giám Đốc",
        "promptEn": "director's office"
      },
      {
        "key": "presidential_office",
        "labelVi": "Văn Phòng Tổng Thống",
        "promptEn": "presidential office"
      },
      {
        "key": "vtv_studio",
        "labelVi": "Trường Quay VTV",
        "promptEn": "VTV studio"
      },
      {
        "key": "current_events_studio",
        "labelVi": "Trường Quay Thời Sự",
        "promptEn": "current events studio"
      },
      {
        "key": "mc_weather_forecast_evening",
        "labelVi": "MC Dự Báo Thời Tiết Tối",
        "promptEn": "MC weather forecast evening"
      },
      {
        "key": "plain",
        "labelVi": "Nền Trơn",
        "promptEn": "Plain"
      },
      {
        "key": "white_background",
        "labelVi": "Nền Trắng",
        "promptEn": "white background"
      },
      {
        "key": "black_background",
        "labelVi": "Nền Đen",
        "promptEn": "Black background"
      },
      {
        "key": "green_background",
        "labelVi": "Nền Xanh Lá",
        "promptEn": "green background"
      },
      {
        "key": "green_photo_backdrop",
        "labelVi": "Phông Ảnh Xanh Lá",
        "promptEn": "Green photo backdrop"
      },
      {
        "key": "white_photo_backdrop",
        "labelVi": "Phông Ảnh Trắng",
        "promptEn": "White photo backdrop"
      },
      {
        "key": "black_photo_backdrop",
        "labelVi": "Phông Ảnh Đen",
        "promptEn": "Black photo backdrop"
      },
      {
        "key": "city",
        "labelVi": "Thành Phố",
        "promptEn": "city"
      },
      {
        "key": "nature",
        "labelVi": "Thiên Nhiên",
        "promptEn": "nature"
      },
      {
        "key": "indoors",
        "labelVi": "Trong Nhà",
        "promptEn": "indoors"
      },
      {
        "key": "library",
        "labelVi": "Thư Viện",
        "promptEn": "Library"
      },
      {
        "key": "bookstore",
        "labelVi": "Hiệu Sách",
        "promptEn": "Bookstore"
      },
      {
        "key": "supermarket",
        "labelVi": "Siêu Thị",
        "promptEn": "Supermarket"
      },
      {
        "key": "shopping_mall",
        "labelVi": "Trung Tâm Thương Mại",
        "promptEn": "Shopping mall"
      },
      {
        "key": "theater",
        "labelVi": "Nhà Hát",
        "promptEn": "theater"
      },
      {
        "key": "opera_house",
        "labelVi": "Nhà Hát Lớn",
        "promptEn": "Opera House"
      },
      {
        "key": "cinema",
        "labelVi": "Rạp Chiếu Phim",
        "promptEn": "cinema"
      },
      {
        "key": "train_station",
        "labelVi": "Ga Tàu",
        "promptEn": "Train station"
      },
      {
        "key": "airport",
        "labelVi": "Sân Bay",
        "promptEn": "Airport"
      },
      {
        "key": "hotel_lobby",
        "labelVi": "Sảnh Khách Sạn",
        "promptEn": "Hotel lobby"
      },
      {
        "key": "rooftop",
        "labelVi": "Sân Thượng",
        "promptEn": "Rooftop"
      },
      {
        "key": "balcony",
        "labelVi": "Ban Công",
        "promptEn": "Balcony"
      },
      {
        "key": "market_bazaar",
        "labelVi": "Chợ",
        "promptEn": "Market / Bazaar"
      },
      {
        "key": "classroom",
        "labelVi": "Lớp Học",
        "promptEn": "Classroom"
      },
      {
        "key": "laboratory",
        "labelVi": "Phòng Thí Nghiệm",
        "promptEn": "Laboratory"
      },
      {
        "key": "beach",
        "labelVi": "Bãi Biển",
        "promptEn": "Beach"
      },
      {
        "key": "conference_hall",
        "labelVi": "Hội Trường",
        "promptEn": "Conference hall"
      },
      {
        "key": "mountain",
        "labelVi": "Núi",
        "promptEn": "Mountain"
      },
      {
        "key": "workshop",
        "labelVi": "Xưởng Làm Việc",
        "promptEn": "Workshop"
      },
      {
        "key": "forest",
        "labelVi": "Rừng",
        "promptEn": "Forest"
      },
      {
        "key": "desert",
        "labelVi": "Sa Mạc",
        "promptEn": "Desert"
      },
      {
        "key": "garden",
        "labelVi": "Vườn",
        "promptEn": "Garden"
      },
      {
        "key": "lake",
        "labelVi": "Hồ",
        "promptEn": "Lake"
      },
      {
        "key": "museum",
        "labelVi": "Bảo Tàng",
        "promptEn": "Museum"
      },
      {
        "key": "art_gallery",
        "labelVi": "Triển Lãm Nghệ Thuật",
        "promptEn": "Art gallery"
      },
      {
        "key": "concert_hall",
        "labelVi": "Phòng Hòa Nhạc",
        "promptEn": "Concert hall"
      },
      {
        "key": "studio",
        "labelVi": "Studio",
        "promptEn": "Studio"
      },
      {
        "key": "temple",
        "labelVi": "Đền",
        "promptEn": "Temple"
      },
      {
        "key": "church",
        "labelVi": "Nhà Thờ",
        "promptEn": "Church"
      },
      {
        "key": "castle",
        "labelVi": "Lâu Đài",
        "promptEn": "Castle"
      },
      {
        "key": "countryside",
        "labelVi": "Nông Thôn",
        "promptEn": "countryside"
      },
      {
        "key": "peaceful_countryside",
        "labelVi": "Làng Quê Yên Bình",
        "promptEn": "peaceful countryside"
      },
      {
        "key": "ancient_village",
        "labelVi": "Làng Cổ",
        "promptEn": "ancient village"
      },
      {
        "key": "field",
        "labelVi": "Cánh Đồng",
        "promptEn": "field"
      },
      {
        "key": "rice_fields",
        "labelVi": "Đồng Lúa",
        "promptEn": "rice fields"
      },
      {
        "key": "ripe_rice_fields",
        "labelVi": "Đồng Lúa Chín",
        "promptEn": "ripe rice fields"
      },
      {
        "key": "under_the_field",
        "labelVi": "Dưới Ruộng",
        "promptEn": "under the field"
      },
      {
        "key": "steppe",
        "labelVi": "Thảo Nguyên",
        "promptEn": "steppe"
      },
      {
        "key": "green_grasslands",
        "labelVi": "Đồng Cỏ Xanh",
        "promptEn": "green grasslands"
      },
      {
        "key": "river",
        "labelVi": "Sông",
        "promptEn": "river"
      },
      {
        "key": "river_side",
        "labelVi": "Bờ Sông",
        "promptEn": "river side"
      },
      {
        "key": "living_room",
        "labelVi": "Phòng Khách",
        "promptEn": "living room"
      },
      {
        "key": "bathroom",
        "labelVi": "Phòng Tắm",
        "promptEn": "bathroom"
      },
      {
        "key": "room_door",
        "labelVi": "Cửa Phòng",
        "promptEn": "room door"
      },
      {
        "key": "bedroom",
        "labelVi": "Phòng Ngủ",
        "promptEn": "bedroom"
      },
      {
        "key": "bedroom_door",
        "labelVi": "Cửa Phòng Ngủ",
        "promptEn": "bedroom door"
      },
      {
        "key": "living_room_door",
        "labelVi": "Cửa Phòng Khách",
        "promptEn": "living room door"
      },
      {
        "key": "living_room_window",
        "labelVi": "Cửa Sổ Phòng Khách",
        "promptEn": "living room window"
      },
      {
        "key": "on_the_bed",
        "labelVi": "Trên Giường",
        "promptEn": "on the bed"
      },
      {
        "key": "bathtub",
        "labelVi": "Bồn Tắm",
        "promptEn": "bathtub"
      },
      {
        "key": "on_the_sofa",
        "labelVi": "Trên Ghế Sofa",
        "promptEn": "on the sofa"
      },
      {
        "key": "sofa",
        "labelVi": "Ghế Sofa",
        "promptEn": "sofa"
      },
      {
        "key": "kitchen",
        "labelVi": "Nhà Bếp",
        "promptEn": "kitchen"
      },
      {
        "key": "flower_garden",
        "labelVi": "Vườn Hoa",
        "promptEn": "flower garden"
      },
      {
        "key": "rose_garden",
        "labelVi": "Vườn Hồng",
        "promptEn": "rose garden"
      },
      {
        "key": "in_the_car",
        "labelVi": "Trong Ô Tô",
        "promptEn": "In the car"
      },
      {
        "key": "in_car_luxury",
        "labelVi": "Trong Xe Sang",
        "promptEn": "in car luxury"
      },
      {
        "key": "stand_next_to_car_luxury",
        "labelVi": "Đứng Cạnh Xe Sang",
        "promptEn": "stand next to the car luxury"
      },
      {
        "key": "standing_by_door_car_luxury",
        "labelVi": "Đứng Bên Cửa Xe Sang",
        "promptEn": "standing by the door the carluxury"
      },
      {
        "key": "driving_the_car",
        "labelVi": "Lái Xe",
        "promptEn": "driving the car"
      },
      {
        "key": "on_moto",
        "labelVi": "Trên Mô Tô",
        "promptEn": "on moto"
      },
      {
        "key": "on_motorbike",
        "labelVi": "Trên Xe Máy",
        "promptEn": "on motorbike"
      },
      {
        "key": "on_motorbike_luxury",
        "labelVi": "Trên Xe Máy Sang",
        "promptEn": "on motorbike luxury"
      },
      {
        "key": "pool",
        "labelVi": "Hồ Bơi",
        "promptEn": "pool"
      },
      {
        "key": "infinity_pool",
        "labelVi": "Hồ Bơi Vô Cực",
        "promptEn": "infinity pool"
      },
      {
        "key": "under_swimming_pool",
        "labelVi": "Dưới Hồ Bơi",
        "promptEn": "under the swimming pool"
      },
      {
        "key": "gym",
        "labelVi": "Phòng Tập Gym",
        "promptEn": "gym"
      },
      {
        "key": "gym_luxury",
        "labelVi": "Phòng Gym Sang Trọng",
        "promptEn": "gym luxury"
      },
      {
        "key": "paris",
        "labelVi": "Paris",
        "promptEn": "paris"
      },
      {
        "key": "london",
        "labelVi": "London",
        "promptEn": "london"
      },
      {
        "key": "newyork",
        "labelVi": "New York",
        "promptEn": "newyork"
      },
      {
        "key": "hoan_kiem_lake",
        "labelVi": "Hồ Hoàn Kiếm",
        "promptEn": "hoan kiem lake"
      },
      {
        "key": "lakeside",
        "labelVi": "Bờ Hồ",
        "promptEn": "lakeside"
      },
      {
        "key": "eiffel_tower",
        "labelVi": "Tháp Eiffel",
        "promptEn": "Eiffel Tower"
      },
      {
        "key": "liberties",
        "labelVi": "Tượng Nữ Thần Tự Do",
        "promptEn": "liberties"
      },
      {
        "key": "luxury_street",
        "labelVi": "Phố Hàng Hiệu",
        "promptEn": "luxury street"
      },
      {
        "key": "tree_lined_streets",
        "labelVi": "Đường Rợp Bóng Cây",
        "promptEn": "tree-lined streets"
      },
      {
        "key": "phan_dinh_phung_street",
        "labelVi": "Phố Phan Đình Phùng",
        "promptEn": "Phan Dinh Phung Street"
      },
      {
        "key": "urban_area",
        "labelVi": "Khu Đô Thị",
        "promptEn": "urban area"
      },
      {
        "key": "new_urban_area",
        "labelVi": "Khu Đô Thị Mới",
        "promptEn": "new urban area"
      },
      {
        "key": "new_luxury_urban_area",
        "labelVi": "Khu Đô Thị Mới Cao Cấp",
        "promptEn": "new luxury urban area"
      },
      {
        "key": "luxury_urban_area",
        "labelVi": "Khu Đô Thị Cao Cấp",
        "promptEn": "luxury urban area"
      },
      {
        "key": "hanoi_old_quarter",
        "labelVi": "Phố Cổ Hà Nội",
        "promptEn": "Hanoi Old Quarter"
      },
      {
        "key": "hanoi_opera_house",
        "labelVi": "Nhà Hát Lớn Hà Nội",
        "promptEn": "Hanoi Opera House"
      },
      {
        "key": "hanoi_streets",
        "labelVi": "Đường Phố Hà Nội",
        "promptEn": "Hanoi streets"
      },
      {
        "key": "saigon_streets",
        "labelVi": "Đường Phố Sài Gòn",
        "promptEn": "Saigon streets"
      },
      {
        "key": "independence_palace",
        "labelVi": "Dinh Độc Lập",
        "promptEn": "Independence Palace"
      },
      {
        "key": "under_big_building",
        "labelVi": "Dưới Tòa Nhà Lớn",
        "promptEn": "under the big building"
      },
      {
        "key": "trang_tien_plaza_lobby",
        "labelVi": "Sảnh Tràng Tiền Plaza",
        "promptEn": "Trang Tien Plaza lobby"
      },
      {
        "key": "trang_tien_plaza_street",
        "labelVi": "Phố Tràng Tiền Plaza",
        "promptEn": "Trang Tien Plaza street"
      },
      {
        "key": "ngo_quyen_street",
        "labelVi": "Phố Ngô Quyền",
        "promptEn": "Ngo Quyen Street"
      },
      {
        "key": "hanoi_post_office",
        "labelVi": "Bưu Điện Hà Nội",
        "promptEn": "Hanoi Post Office"
      },
      {
        "key": "hanoi_post_office_lobby",
        "labelVi": "Sảnh Bưu Điện Hà Nội",
        "promptEn": "Hanoi Post Office lobby"
      },
      {
        "key": "park",
        "labelVi": "Công Viên",
        "promptEn": "park"
      },
      {
        "key": "park_bench",
        "labelVi": "Ghế Đá Công Viên",
        "promptEn": "park bench"
      },
      {
        "key": "university_campus",
        "labelVi": "Sân Trường Đại Học",
        "promptEn": "university campus"
      },
      {
        "key": "hust_campus",
        "labelVi": "Sân Trường Bách Khoa",
        "promptEn": "Back Khoa University campus"
      },
      {
        "key": "vnu_campus",
        "labelVi": "Sân Trường Quốc Gia",
        "promptEn": "Quoc Gia University campus"
      },
      {
        "key": "vinuni_campus",
        "labelVi": "Sân Trường Vin University",
        "promptEn": "Vin University campus"
      },
      {
        "key": "lecture_hall",
        "labelVi": "Giảng Đường",
        "promptEn": "lecture hall"
      },
      {
        "key": "university_lecture_hall",
        "labelVi": "Giảng Đường Đại Học",
        "promptEn": "university lecture hall"
      },
      {
        "key": "podium",
        "labelVi": "Bục Giảng",
        "promptEn": "podium"
      },
      {
        "key": "hanoi_flagpole",
        "labelVi": "Cột Cờ Hà Nội",
        "promptEn": "Hanoi Flagpole"
      },
      {
        "key": "ben_thanh_market",
        "labelVi": "Chợ Bến Thành",
        "promptEn": "Ben Thanh Market"
      },
      {
        "key": "subway_station",
        "labelVi": "Ga Tàu Điện Ngầm",
        "promptEn": "subway station"
      },
      {
        "key": "hanoi_cathedral",
        "labelVi": "Nhà Thờ Lớn Hà Nội",
        "promptEn": "Hanoi Cathedral"
      },
      {
        "key": "ho_chi_minh_mausoleum",
        "labelVi": "Lăng Bác",
        "promptEn": "Ho Chi Minh Mausoleum"
      },
      {
        "key": "abstract",
        "labelVi": "Trừu Tượng",
        "promptEn": "abstract"
      },
      {
        "key": "none",
        "labelVi": "Không Có",
        "promptEn": "None"
      }
    ]
  },
  {
    "id": "weather",
    "labelVi": "Thời Tiết",
    "labelEn": "Weather",
    "type": "single",
    "options": [
      {
        "key": "sunny",
        "labelVi": "Nắng",
        "promptEn": "Sunny"
      },
      {
        "key": "raining",
        "labelVi": "Mưa",
        "promptEn": "Raining"
      },
      {
        "key": "very_sunny",
        "labelVi": "Nắng Gắt",
        "promptEn": "very sunny"
      },
      {
        "key": "overcast",
        "labelVi": "Nhiều Mây",
        "promptEn": "Overcast"
      },
      {
        "key": "bright_sunshine",
        "labelVi": "Nắng Rực Rỡ",
        "promptEn": "bright sunshine"
      },
      {
        "key": "light_rain",
        "labelVi": "Mưa Nhẹ",
        "promptEn": "Light rain"
      },
      {
        "key": "heavy_rain",
        "labelVi": "Mưa To",
        "promptEn": "Heavy rain"
      },
      {
        "key": "fog",
        "labelVi": "Sương Mù",
        "promptEn": "Fog"
      },
      {
        "key": "snowing",
        "labelVi": "Tuyết Rơi",
        "promptEn": "Snowing"
      },
      {
        "key": "sunrise",
        "labelVi": "Bình Minh",
        "promptEn": "Sunrise"
      },
      {
        "key": "sunset",
        "labelVi": "Hoàng Hôn",
        "promptEn": "Sunset"
      },
      {
        "key": "dawn",
        "labelVi": "Rạng Đông",
        "promptEn": "Dawn"
      },
      {
        "key": "morning",
        "labelVi": "Buổi Sáng",
        "promptEn": "Morning"
      },
      {
        "key": "yellow_sunshine",
        "labelVi": "Nắng Vàng",
        "promptEn": "Yellow sunshine"
      },
      {
        "key": "strong_winds",
        "labelVi": "Gió Mạnh",
        "promptEn": "Strong winds"
      },
      {
        "key": "light_breeze",
        "labelVi": "Gió Nhẹ",
        "promptEn": "light breeze"
      },
      {
        "key": "spring",
        "labelVi": "Mùa Xuân",
        "promptEn": "spring"
      },
      {
        "key": "autumn",
        "labelVi": "Mùa Thu",
        "promptEn": "autumn"
      },
      {
        "key": "summer",
        "labelVi": "Mùa Hè",
        "promptEn": "summer"
      },
      {
        "key": "winter",
        "labelVi": "Mùa Đông",
        "promptEn": "winter"
      },
      {
        "key": "none",
        "labelVi": "Không Có",
        "promptEn": "None"
      }
    ]
  },
  {
    "id": "timing",
    "labelVi": "Thời Gian Trong Ngày",
    "labelEn": "Timing",
    "type": "single",
    "options": [
      {
        "key": "morning",
        "labelVi": "Buổi Sáng",
        "promptEn": "Morning"
      },
      {
        "key": "noon",
        "labelVi": "Buổi Trưa",
        "promptEn": "noon"
      },
      {
        "key": "early_afternoon",
        "labelVi": "Đầu Giờ Chiều",
        "promptEn": "early afternoon"
      },
      {
        "key": "afternoon",
        "labelVi": "Buổi Chiều",
        "promptEn": "afternoon"
      },
      {
        "key": "dusk",
        "labelVi": "Chạng Vạng",
        "promptEn": "dusk"
      },
      {
        "key": "dawn",
        "labelVi": "Rạng Đông",
        "promptEn": "Dawn"
      },
      {
        "key": "night",
        "labelVi": "Ban Đêm",
        "promptEn": "night"
      },
      {
        "key": "evening",
        "labelVi": "Buổi Tối",
        "promptEn": "evening"
      },
      {
        "key": "near_dawn",
        "labelVi": "Gần Sáng",
        "promptEn": "near dawn"
      },
      {
        "key": "none",
        "labelVi": "Không Có",
        "promptEn": "None"
      }
    ]
  },
  {
    "id": "lighting",
    "labelVi": "Ánh Sáng",
    "labelEn": "Lighting",
    "type": "single",
    "options": [
      {
        "key": "natural",
        "labelVi": "Tự Nhiên",
        "promptEn": "Natural"
      },
      {
        "key": "studio",
        "labelVi": "Studio",
        "promptEn": "Studio"
      },
      {
        "key": "soft",
        "labelVi": "Ánh Sáng Mềm",
        "promptEn": "Soft"
      },
      {
        "key": "hard",
        "labelVi": "Ánh Sáng Gắt",
        "promptEn": "Hard"
      },
      {
        "key": "neon",
        "labelVi": "Đèn Neon",
        "promptEn": "Neon"
      },
      {
        "key": "golden_hour",
        "labelVi": "Giờ Vàng",
        "promptEn": "Golden Hour"
      },
      {
        "key": "golden_hour_cinematic",
        "labelVi": "Ánh Sáng Điện Ảnh Giờ Vàng",
        "promptEn": "golden hour cinematic light"
      },
      {
        "key": "blue_hour",
        "labelVi": "Giờ Xanh",
        "promptEn": "Blue Hour"
      },
      {
        "key": "sunrise_sunset",
        "labelVi": "Bình Minh / Hoàng Hôn",
        "promptEn": "Sunrise / Sunset"
      },
      {
        "key": "midday_light",
        "labelVi": "Ánh Sáng Giữa Ngày",
        "promptEn": "Midday Light"
      },
      {
        "key": "overcast",
        "labelVi": "Nhiều Mây",
        "promptEn": "Overcast"
      },
      {
        "key": "shade_light",
        "labelVi": "Ánh Sáng Trong Bóng Râm",
        "promptEn": "Shade Light"
      },
      {
        "key": "key_light",
        "labelVi": "Đèn Chính",
        "promptEn": "Key Light"
      },
      {
        "key": "fill_light",
        "labelVi": "Đèn Phụ",
        "promptEn": "Fill Light"
      },
      {
        "key": "back_light",
        "labelVi": "Đèn Ngược",
        "promptEn": "Back Light"
      },
      {
        "key": "rim_light",
        "labelVi": "Đèn Viền",
        "promptEn": "Rim Light"
      },
      {
        "key": "hair_light",
        "labelVi": "Đèn Tóc",
        "promptEn": "Hair Light"
      },
      {
        "key": "side_light",
        "labelVi": "Đèn Bên",
        "promptEn": "Side Light"
      },
      {
        "key": "top_light",
        "labelVi": "Đèn Từ Trên Cao",
        "promptEn": "Top Light"
      },
      {
        "key": "low_light",
        "labelVi": "Ánh Sáng Yếu",
        "promptEn": "Low Light"
      },
      {
        "key": "bottom_light",
        "labelVi": "Đèn Từ Dưới",
        "promptEn": "Bottom Light"
      },
      {
        "key": "rembrandt_lighting",
        "labelVi": "Ánh Sáng Rembrandt",
        "promptEn": "Rembrandt Lighting"
      },
      {
        "key": "split_lighting",
        "labelVi": "Ánh Sáng Chia Đôi",
        "promptEn": "Split Lighting"
      },
      {
        "key": "butterfly_paramount_lighting",
        "labelVi": "Ánh Sáng Bướm",
        "promptEn": "Butterfly / Paramount Lighting"
      },
      {
        "key": "loop_lighting",
        "labelVi": "Ánh Sáng Vòng",
        "promptEn": "Loop Lighting"
      },
      {
        "key": "silhouette",
        "labelVi": "Ngược Sáng",
        "promptEn": "Silhouette"
      },
      {
        "key": "low_key_lighting",
        "labelVi": "Tông Tối",
        "promptEn": "Low Key Lighting"
      },
      {
        "key": "high_key_lighting",
        "labelVi": "Tông Sáng",
        "promptEn": "High Key Lighting"
      },
      {
        "key": "dramatic_lighting",
        "labelVi": "Ánh Sáng Kịch Tính",
        "promptEn": "dramatic lighting"
      },
      {
        "key": "glowing_blue_neon",
        "labelVi": "Neon Xanh Dương Phát Sáng",
        "promptEn": "glowing blue neon"
      },
      {
        "key": "reflective_surfaces",
        "labelVi": "Bề Mặt Phản Chiếu",
        "promptEn": "reflective surfaces"
      },
      {
        "key": "volumetric_lighting",
        "labelVi": "Ánh Sáng Khối",
        "promptEn": "Volumetric Lighting"
      },
      {
        "key": "crepuscular_rays_god_rays",
        "labelVi": "Tia Sáng Rạng Đông",
        "promptEn": "Crepuscular Rays/God Rays"
      },
      {
        "key": "haze_mist_fog",
        "labelVi": "Sương Mù / Màn Sương",
        "promptEn": "Haze / Mist / Fog"
      },
      {
        "key": "caustics",
        "labelVi": "Tụ Quang",
        "promptEn": "Caustics"
      },
      {
        "key": "subsurface_scattering_sss",
        "labelVi": "Tán Xạ Dưới Bề Mặt",
        "promptEn": "Subsurface Scattering (SSS)"
      },
      {
        "key": "iridescence_pearlescent",
        "labelVi": "Ánh Xà Cừ",
        "promptEn": "Iridescence / Pearlescent"
      },
      {
        "key": "candlelight",
        "labelVi": "Ánh Nến",
        "promptEn": "Candlelight"
      },
      {
        "key": "firelight",
        "labelVi": "Ánh Lửa",
        "promptEn": "Firelight"
      },
      {
        "key": "bioluminescent",
        "labelVi": "Phát Quang Sinh Học",
        "promptEn": "Bioluminescent"
      },
      {
        "key": "tungsten_light",
        "labelVi": "Đèn Tungsten",
        "promptEn": "Tungsten Light"
      },
      {
        "key": "fluorescent_light",
        "labelVi": "Đèn Huỳnh Quang",
        "promptEn": "Fluorescent Light"
      },
      {
        "key": "film_noir_lighting",
        "labelVi": "Ánh Sáng Phim Đen",
        "promptEn": "Film Noir Lighting"
      },
      {
        "key": "chiaroscuro",
        "labelVi": "Tương Phản Sáng Tối",
        "promptEn": "Chiaroscuro"
      },
      {
        "key": "none",
        "labelVi": "Không Có",
        "promptEn": "None"
      }
    ]
  },
  {
    "id": "lightingBalance",
    "labelVi": "Cân Bằng Sáng",
    "labelEn": "Lighting Balance",
    "type": "single",
    "options": [
      {
        "key": "balanced_lighting",
        "labelVi": "Ánh Sáng Cân Bằng",
        "promptEn": "Balanced Lighting"
      },
      {
        "key": "balanced_exposure",
        "labelVi": "Phơi Sáng Cân Bằng",
        "promptEn": "Balanced Exposure"
      },
      {
        "key": "low_key_lighting",
        "labelVi": "Tông Tối",
        "promptEn": "Low Key Lighting"
      },
      {
        "key": "overexposure",
        "labelVi": "Quá Sáng",
        "promptEn": "Overexposure"
      },
      {
        "key": "underexposure",
        "labelVi": "Thiếu Sáng",
        "promptEn": "Underexposure"
      },
      {
        "key": "high_key_lighting",
        "labelVi": "Tông Sáng",
        "promptEn": "High Key Lighting"
      },
      {
        "key": "dynamic_range_balance",
        "labelVi": "Cân Bằng Dải Tương Phản",
        "promptEn": "Dynamic Range Balance"
      },
      {
        "key": "white_balance",
        "labelVi": "Cân Bằng Trắng",
        "promptEn": "White Balance"
      },
      {
        "key": "none",
        "labelVi": "Không Có",
        "promptEn": "None"
      }
    ]
  },
  {
    "id": "neckAccessories",
    "labelVi": "Phụ Kiện Cổ",
    "labelEn": "Neck Accessories",
    "type": "single",
    "options": [
      {
        "key": "random",
        "labelVi": "Ngẫu Nhiên",
        "promptEn": "Random"
      },
      {
        "key": "necklace",
        "labelVi": "Dây Chuyền",
        "promptEn": "necklace"
      },
      {
        "key": "pearl_necklace",
        "labelVi": "Vòng Cổ Ngọc Trai",
        "promptEn": "pearl necklace"
      },
      {
        "key": "gold_necklace",
        "labelVi": "Dây Chuyền Vàng",
        "promptEn": "gold necklace"
      },
      {
        "key": "diamond_necklace",
        "labelVi": "Dây Chuyền Kim Cương",
        "promptEn": "diamond necklace"
      },
      {
        "key": "accessories_luxury",
        "labelVi": "Phụ Kiện Cao Cấp",
        "promptEn": "Accessories Luxury"
      },
      {
        "key": "none",
        "labelVi": "Không Có",
        "promptEn": "None"
      }
    ]
  },
  {
    "id": "handAccessories",
    "labelVi": "Phụ Kiện Tay",
    "labelEn": "Hand Accessories",
    "type": "single",
    "options": [
      {
        "key": "random",
        "labelVi": "Ngẫu Nhiên",
        "promptEn": "Random"
      },
      {
        "key": "womens_watches",
        "labelVi": "Đồng Hồ Nữ",
        "promptEn": "women's watches"
      },
      {
        "key": "bracelet",
        "labelVi": "Vòng Tay",
        "promptEn": "bracelet"
      },
      {
        "key": "beaded_bracelets",
        "labelVi": "Vòng Hạt",
        "promptEn": "beaded bracelets"
      },
      {
        "key": "shake_hands",
        "labelVi": "Lắc Tay",
        "promptEn": "shake hands"
      },
      {
        "key": "diamond_bracelet",
        "labelVi": "Vòng Tay Kim Cương",
        "promptEn": "diamond bracelet"
      },
      {
        "key": "gold_bracelet",
        "labelVi": "Vòng Tay Vàng",
        "promptEn": "gold bracelet"
      },
      {
        "key": "silver_bracelet",
        "labelVi": "Vòng Tay Bạc",
        "promptEn": "silver bracelet"
      },
      {
        "key": "accessories_luxury",
        "labelVi": "Phụ Kiện Cao Cấp",
        "promptEn": "Accessories Luxury"
      },
      {
        "key": "none",
        "labelVi": "Không Có",
        "promptEn": "None"
      }
    ]
  },
  {
    "id": "footAccessories",
    "labelVi": "Phụ Kiện Chân (Giày/Dép)",
    "labelEn": "Foot Accessories",
    "type": "single",
    "options": [
      {
        "key": "random",
        "labelVi": "Ngẫu Nhiên",
        "promptEn": "Random"
      },
      {
        "key": "shoes",
        "labelVi": "Giày",
        "promptEn": "shoes"
      },
      {
        "key": "sneakers",
        "labelVi": "Giày Thể Thao",
        "promptEn": "sneakers"
      },
      {
        "key": "high_heels",
        "labelVi": "Giày Cao Gót",
        "promptEn": "high heels"
      },
      {
        "key": "sandal",
        "labelVi": "Sandal",
        "promptEn": "sandal"
      },
      {
        "key": "slippers",
        "labelVi": "Dép",
        "promptEn": "slippers"
      },
      {
        "key": "high_top_shoes",
        "labelVi": "Giày Cổ Cao",
        "promptEn": "high-top shoes"
      },
      {
        "key": "womens_boots",
        "labelVi": "Bốt Nữ",
        "promptEn": "women's boots"
      },
      {
        "key": "high_boots",
        "labelVi": "Bốt Cao Cổ",
        "promptEn": "high boots"
      },
      {
        "key": "mens_shoes",
        "labelVi": "Giày Nam",
        "promptEn": "men's shoes"
      },
      {
        "key": "western_shoes",
        "labelVi": "Giày Tây",
        "promptEn": "western shoes"
      },
      {
        "key": "accessories_luxury",
        "labelVi": "Phụ Kiện Cao Cấp",
        "promptEn": "Accessories Luxury"
      },
      {
        "key": "none",
        "labelVi": "Không Có",
        "promptEn": "None"
      }
    ]
  },
  {
    "id": "hairAccessories",
    "labelVi": "Phụ Kiện Tóc",
    "labelEn": "Hair Accessories",
    "type": "multiple",
    "options": [
      {
        "key": "random",
        "labelVi": "Ngẫu Nhiên",
        "promptEn": "Random"
      },
      {
        "key": "luxury_accessories",
        "labelVi": "Phụ Kiện Cao Cấp",
        "promptEn": "luxury accessories"
      },
      {
        "key": "claw_clips",
        "labelVi": "Kẹp Càng Cua",
        "promptEn": "Claw Clips"
      },
      {
        "key": "jaw_clips",
        "labelVi": "Kẹp Hàm",
        "promptEn": "Jaw Clips"
      },
      {
        "key": "alice_bands",
        "labelVi": "Băng Đô Alice",
        "promptEn": "Alice bands"
      },
      {
        "key": "headbands",
        "labelVi": "Băng Đô",
        "promptEn": "Headbands"
      },
      {
        "key": "scrunchies",
        "labelVi": "Dây Buộc Tóc Vải",
        "promptEn": "Scrunchies"
      },
      {
        "key": "bobby_pins",
        "labelVi": "Kẹp Tăm",
        "promptEn": "Bobby Pins"
      },
      {
        "key": "hair_pins",
        "labelVi": "Ghim Tóc",
        "promptEn": "Hair Pins"
      },
      {
        "key": "ribbons",
        "labelVi": "Ruy Băng",
        "promptEn": "Ribbons"
      },
      {
        "key": "hair_scarves",
        "labelVi": "Khăn Lụa Buộc Tóc",
        "promptEn": "Hair Scarves"
      },
      {
        "key": "hair_combs",
        "labelVi": "Lược Cài Tóc",
        "promptEn": "Hair Combs"
      },
      {
        "key": "decorative_combs",
        "labelVi": "Lược Trang Trí",
        "promptEn": "Decorative Combs"
      },
      {
        "key": "tiaras",
        "labelVi": "Vương Miện Nhỏ",
        "promptEn": "Tiaras"
      },
      {
        "key": "crowns",
        "labelVi": "Vương Miện",
        "promptEn": "Crowns"
      },
      {
        "key": "hairpieces",
        "labelVi": "Tóc Giả Cài",
        "promptEn": "Hairpieces"
      },
      {
        "key": "hair_extensions",
        "labelVi": "Tóc Nối",
        "promptEn": "Hair Extensions"
      },
      {
        "key": "hair_clips_on_extensions",
        "labelVi": "Tóc Nối Dạng Kẹp",
        "promptEn": "Hair Clips-on Extensions"
      },
      {
        "key": "buyao",
        "labelVi": "Trâm Buyao",
        "promptEn": "Buyao"
      },
      {
        "key": "tassel_hairpins",
        "labelVi": "Trâm Tua Rua",
        "promptEn": "Tassel Hairpins"
      },
      {
        "key": "none",
        "labelVi": "Không Có",
        "promptEn": "None"
      }
    ]
  },
  {
    "id": "earAccessories",
    "labelVi": "Phụ Kiện Tai",
    "labelEn": "Ear Accessories",
    "type": "multiple",
    "options": [
      {
        "key": "random",
        "labelVi": "Ngẫu Nhiên",
        "promptEn": "Random"
      },
      {
        "key": "luxury_accessories",
        "labelVi": "Phụ Kiện Cao Cấp",
        "promptEn": "luxury accessories"
      },
      {
        "key": "earrings",
        "labelVi": "Khuyên Tai",
        "promptEn": "Earrings"
      },
      {
        "key": "ear_cuffs",
        "labelVi": "Khuyên Vành Tai",
        "promptEn": "Ear Cuffs"
      },
      {
        "key": "ear_chains",
        "labelVi": "Khuyên Tai Dây Xích",
        "promptEn": "Ear Chains"
      },
      {
        "key": "ear_cuff_chains",
        "labelVi": "Khuyên Vành Tai Dây Xích",
        "promptEn": "Ear Cuff Chains"
      },
      {
        "key": "ear_jackets",
        "labelVi": "Khuyên Tai Jacket",
        "promptEn": "Ear Jackets"
      },
      {
        "key": "ear_climbers",
        "labelVi": "Khuyên Tai Leo",
        "promptEn": "Ear Climbers"
      },
      {
        "key": "ear_crawlers",
        "labelVi": "Khuyên Tai Crawler",
        "promptEn": "Ear Crawlers"
      },
      {
        "key": "huggies",
        "labelVi": "Khuyên Tai Ôm",
        "promptEn": "Huggies"
      },
      {
        "key": "hoop_earrings",
        "labelVi": "Khuyên Tai Tròn",
        "promptEn": "Hoop Earrings"
      },
      {
        "key": "gold",
        "labelVi": "Vàng",
        "promptEn": "Gold"
      },
      {
        "key": "silver",
        "labelVi": "Bạc",
        "promptEn": "Silver"
      },
      {
        "key": "diamond",
        "labelVi": "Kim Cương",
        "promptEn": "Diamond"
      },
      {
        "key": "quartz",
        "labelVi": "Thạch Anh",
        "promptEn": "Quartz"
      },
      {
        "key": "amethyst",
        "labelVi": "Thạch Anh Tím",
        "promptEn": "Amethyst"
      },
      {
        "key": "crystal",
        "labelVi": "Pha Lê",
        "promptEn": "Crystal"
      },
      {
        "key": "plastic",
        "labelVi": "Nhựa",
        "promptEn": "Plastic"
      },
      {
        "key": "natural",
        "labelVi": "Tự Nhiên",
        "promptEn": "Natural"
      },
      {
        "key": "none",
        "labelVi": "Không Có",
        "promptEn": "None"
      }
    ]
  },
  {
    "id": "sleeveLength",
    "labelVi": "Độ Dài Tay Áo",
    "labelEn": "Sleeve Length",
    "type": "single",
    "options": [
      {
        "key": "none",
        "labelVi": "Không Có",
        "promptEn": "None"
      },
      {
        "key": "make_long",
        "labelVi": "Làm Cho Dài Ra",
        "promptEn": "Make long"
      },
      {
        "key": "make_short",
        "labelVi": "Làm Cho Ngắn Lại",
        "promptEn": "Make short"
      }
    ]
  },
  {
    "id": "garmentLength",
    "labelVi": "Độ Dài Trang Phục",
    "labelEn": "Garment Length",
    "type": "single",
    "options": [
      {
        "key": "none",
        "labelVi": "Không Có",
        "promptEn": "None"
      },
      {
        "key": "make_long",
        "labelVi": "Làm Cho Dài Ra",
        "promptEn": "Make long"
      },
      {
        "key": "make_short",
        "labelVi": "Làm Cho Ngắn Lại",
        "promptEn": "Make short"
      }
    ]
  },
  {
    "id": "decorAccessories",
    "labelVi": "Phụ Kiện Trang Trí",
    "labelEn": "Decor Accessories",
    "type": "multiple",
    "options": [
      {
        "key": "random",
        "labelVi": "Ngẫu Nhiên",
        "promptEn": "Random"
      },
      {
        "key": "luxury_accessories",
        "labelVi": "Phụ Kiện Cao Cấp",
        "promptEn": "luxury accessories"
      },
      {
        "key": "vase",
        "labelVi": "Bình Hoa",
        "promptEn": "vase"
      },
      {
        "key": "christmas_decorations",
        "labelVi": "Đồ Trang Trí Giáng Sinh",
        "promptEn": "Christmas decorations"
      },
      {
        "key": "teddy_bear",
        "labelVi": "Gấu Bông",
        "promptEn": "teddy bear"
      },
      {
        "key": "body_pillow",
        "labelVi": "Gối Ôm",
        "promptEn": "body pillow"
      },
      {
        "key": "luxury_interior",
        "labelVi": "Nội Thất Sang Trọng",
        "promptEn": "luxury interior"
      },
      {
        "key": "lunar_new_year_decoration",
        "labelVi": "Đồ Trang Trí Tết",
        "promptEn": "Lunar New Year decoration"
      },
      {
        "key": "wooden_table",
        "labelVi": "Bàn Gỗ",
        "promptEn": "wooden table"
      },
      {
        "key": "wooden_chair",
        "labelVi": "Ghế Gỗ",
        "promptEn": "wooden chair"
      },
      {
        "key": "piano",
        "labelVi": "Đàn Piano",
        "promptEn": "piano"
      },
      {
        "key": "wall_paintings",
        "labelVi": "Tranh Treo Tường",
        "promptEn": "wall paintings"
      },
      {
        "key": "bonsai_pots",
        "labelVi": "Chậu Bonsai",
        "promptEn": "bonsai pots"
      },
      {
        "key": "antique_clocks",
        "labelVi": "Đồng Hồ Cổ",
        "promptEn": "antique clocks"
      },
      {
        "key": "antique_grandfather_clock",
        "labelVi": "Đồng Hồ Quả Lắc Cổ",
        "promptEn": "antique grandfather clock"
      },
      {
        "key": "luxury_wooden_chair",
        "labelVi": "Ghế Gỗ Sang Trọng",
        "promptEn": "luxury wooden chair"
      },
      {
        "key": "indoor_plants",
        "labelVi": "Cây Trong Nhà",
        "promptEn": "indoor plants"
      },
      {
        "key": "table_work",
        "labelVi": "Bàn Làm Việc",
        "promptEn": "table work"
      },
      {
        "key": "dressing_table",
        "labelVi": "Bàn Trang Điểm",
        "promptEn": "dressing table"
      },
      {
        "key": "luxury_sofa",
        "labelVi": "Sofa Sang Trọng",
        "promptEn": "luxury sofa"
      },
      {
        "key": "wood_painting",
        "labelVi": "Tranh Gỗ",
        "promptEn": "wood painting"
      },
      {
        "key": "wooden_art_painting",
        "labelVi": "Tranh Nghệ Thuật Gỗ",
        "promptEn": "wooden art painting"
      },
      {
        "key": "famous_people_paintings",
        "labelVi": "Tranh Người Nổi Tiếng",
        "promptEn": "famous people paintings"
      },
      {
        "key": "plant_pots",
        "labelVi": "Chậu Cây",
        "promptEn": "plant pots"
      },
      {
        "key": "fish_tank",
        "labelVi": "Bể Cá",
        "promptEn": "fish tank"
      },
      {
        "key": "aquarium",
        "labelVi": "Thủy Cung",
        "promptEn": "aquarium"
      },
      {
        "key": "tea_table",
        "labelVi": "Bàn Trà",
        "promptEn": "tea table"
      },
      {
        "key": "none",
        "labelVi": "Không Có",
        "promptEn": "None"
      }
    ]
  },
  {
    "id": "hairColor",
    "labelVi": "Màu Tóc",
    "labelEn": "Hair Color",
    "type": "single",
    "options": [
      {
        "key": "random",
        "labelVi": "Ngẫu Nhiên",
        "promptEn": "Random"
      },
      {
        "key": "none",
        "labelVi": "Không Có",
        "promptEn": "None"
      },
      {
        "key": "natural_shades",
        "labelVi": "Màu Tự Nhiên",
        "promptEn": "Natural Shades"
      },
      {
        "key": "black",
        "labelVi": "Đen",
        "promptEn": "Black"
      },
      {
        "key": "dark_brown_espresso",
        "labelVi": "Nâu Đậm / Espresso",
        "promptEn": "Dark Brown / Espresso"
      },
      {
        "key": "medium_brown_chestnut",
        "labelVi": "Nâu Vừa / Hạt Dẻ",
        "promptEn": "Medium Brown / Chestnut"
      },
      {
        "key": "light_brown_caramel",
        "labelVi": "Nâu Sáng / Caramel",
        "promptEn": "Light Brown / Caramel"
      },
      {
        "key": "blonde",
        "labelVi": "Vàng Hoe",
        "promptEn": "Blonde"
      },
      {
        "key": "platinum_blonde",
        "labelVi": "Vàng Bạch Kim",
        "promptEn": "Platinum Blonde"
      },
      {
        "key": "golden_blonde",
        "labelVi": "Vàng Óng",
        "promptEn": "Golden Blonde"
      },
      {
        "key": "ash_blonde",
        "labelVi": "Vàng Tro",
        "promptEn": "Ash Blonde"
      },
      {
        "key": "honey_blonde",
        "labelVi": "Vàng Mật Ong",
        "promptEn": "Honey Blonde"
      },
      {
        "key": "ash_brown",
        "labelVi": "Nâu Tro",
        "promptEn": "Ash Brown"
      },
      {
        "key": "smoky_gray_silver_ash",
        "labelVi": "Xám Khói / Bạc Tro",
        "promptEn": "Smoky Gray / Silver Ash"
      },
      {
        "key": "ash_green",
        "labelVi": "Xanh Rêu Tro",
        "promptEn": "Ash Green"
      },
      {
        "key": "smoky_lavender_violet_ash",
        "labelVi": "Oải Hương Khói / Tím Tro",
        "promptEn": "Smoky Lavender / Violet Ash"
      },
      {
        "key": "copper_red",
        "labelVi": "Đỏ Đồng",
        "promptEn": "Copper Red"
      },
      {
        "key": "burgundy_wine_red",
        "labelVi": "Đỏ Rượu Vang",
        "promptEn": "Burgundy / Wine Red"
      },
      {
        "key": "reddish_brown",
        "labelVi": "Nâu Đỏ",
        "promptEn": "Reddish Brown"
      },
      {
        "key": "auburn",
        "labelVi": "Nâu Vàng",
        "promptEn": "Auburn"
      },
      {
        "key": "pastel_pink_rose_gold",
        "labelVi": "Hồng Pastel / Vàng Hồng",
        "promptEn": "Pastel Pink / Rose Gold"
      },
      {
        "key": "mint_baby_blue",
        "labelVi": "Bạc Hà / Xanh Da Trời",
        "promptEn": "Mint / Baby Blue"
      },
      {
        "key": "peach_blonde",
        "labelVi": "Vàng Đào",
        "promptEn": "Peach Blonde"
      },
      {
        "key": "blue_navy_electric_blue",
        "labelVi": "Xanh Dương / Xanh Navy",
        "promptEn": "Blue / Navy / Electric Blue"
      },
      {
        "key": "emerald_green_neon_green",
        "labelVi": "Xanh Ngọc Lục Bảo / Xanh Neon",
        "promptEn": "Emerald Green / Neon Green"
      },
      {
        "key": "deep_purple_violet",
        "labelVi": "Tím Đậm",
        "promptEn": "Deep Purple / Violet"
      },
      {
        "key": "fuchsia_magenta",
        "labelVi": "Hồng Vân Anh / Đỏ Tươi",
        "promptEn": "Fuchsia / Magenta"
      },
      {
        "key": "ombre",
        "labelVi": "Ombre",
        "promptEn": "Ombre"
      },
      {
        "key": "balayage",
        "labelVi": "Balayage",
        "promptEn": "Balayage"
      },
      {
        "key": "highlight_lowlight",
        "labelVi": "Highlight / Lowlight",
        "promptEn": "Highlight / Lowlight"
      },
      {
        "key": "two_tone_peekaboo",
        "labelVi": "Nhuộm Hai Tông / Peekaboo",
        "promptEn": "Two-tone / Peekaboo"
      },
      {
        "key": "ashy_gradient",
        "labelVi": "Chuyển Màu Tro",
        "promptEn": "Ashy Gradient"
      },
      {
        "key": "platinum",
        "labelVi": "Bạch Kim",
        "promptEn": "platinum"
      }
    ]
  },
  {
    "id": "hairStyle",
    "labelVi": "Kiểu Tóc",
    "labelEn": "Hair Style",
    "type": "single",
    "options": [
      {
        "key": "random",
        "labelVi": "Ngẫu Nhiên",
        "promptEn": "Random"
      },
      {
        "key": "none",
        "labelVi": "Không Có",
        "promptEn": "None"
      },
      {
        "key": "shoulder_length",
        "labelVi": "Ngang Vai",
        "promptEn": "shoulder-length"
      },
      {
        "key": "short_hair",
        "labelVi": "Tóc Ngắn",
        "promptEn": "short hair"
      },
      {
        "key": "high_bun",
        "labelVi": "Búi Cao",
        "promptEn": "High bun"
      },
      {
        "key": "long_hair",
        "labelVi": "Tóc Dài",
        "promptEn": "long hair"
      },
      {
        "key": "side_braids",
        "labelVi": "Tết Một Bên",
        "promptEn": "Side braids"
      },
      {
        "key": "tomboy",
        "labelVi": "Tomboy",
        "promptEn": "tomboy"
      },
      {
        "key": "wavy_lob",
        "labelVi": "Lob Gợn Sóng",
        "promptEn": "Wavy Lob"
      },
      {
        "key": "straight_lob",
        "labelVi": "Lob Thẳng",
        "promptEn": "Straight Lob"
      },
      {
        "key": "layered_shoulder_length",
        "labelVi": "Tóc Tỉa Lớp Ngang Vai",
        "promptEn": "Layered Shoulder-length"
      },
      {
        "key": "blunt_cut",
        "labelVi": "Cắt Bằng",
        "promptEn": "Blunt Cut"
      },
      {
        "key": "shoulder_length_with_bangs",
        "labelVi": "Ngang Vai Có Mái",
        "promptEn": "Shoulder-length with Bangs"
      },
      {
        "key": "pixie_cut",
        "labelVi": "Tóc Pixie",
        "promptEn": "Pixie Cut"
      },
      {
        "key": "bob_cut",
        "labelVi": "Tóc Bob",
        "promptEn": "Bob Cut"
      },
      {
        "key": "asymmetrical_bob",
        "labelVi": "Bob Bất Đối Xứng",
        "promptEn": "Asymmetrical Bob"
      },
      {
        "key": "curly_bob",
        "labelVi": "Bob Xoăn",
        "promptEn": "Curly Bob"
      },
      {
        "key": "french_bob",
        "labelVi": "Bob Kiểu Pháp",
        "promptEn": "French Bob"
      },
      {
        "key": "classic_high_bun",
        "labelVi": "Búi Cao Cổ Điển",
        "promptEn": "Classic High Bun"
      },
      {
        "key": "loose_side_braid",
        "labelVi": "Tết Lỏng Một Bên",
        "promptEn": "Loose Side Braid"
      },
      {
        "key": "messy_bun",
        "labelVi": "Búi Rối",
        "promptEn": "Messy Bun"
      },
      {
        "key": "top_knot",
        "labelVi": "Búi Đỉnh Đầu",
        "promptEn": "Top Knot"
      },
      {
        "key": "half_up_half_down",
        "labelVi": "Búi Nửa Đầu",
        "promptEn": "Half-up Half-down"
      },
      {
        "key": "braided_bun",
        "labelVi": "Búi Tết",
        "promptEn": "Braided Bun"
      },
      {
        "key": "sleek_high_bun",
        "labelVi": "Búi Cao Mượt",
        "promptEn": "Sleek High Bun"
      },
      {
        "key": "wavy_long_hair",
        "labelVi": "Tóc Dài Gợn Sóng",
        "promptEn": "Wavy Long Hair"
      },
      {
        "key": "curly_long_hair",
        "labelVi": "Tóc Dài Xoăn",
        "promptEn": "Curly Long Hair"
      },
      {
        "key": "layered_long_hair",
        "labelVi": "Tóc Dài Tỉa Lớp",
        "promptEn": "Layered Long Hair"
      },
      {
        "key": "straight_long_hair",
        "labelVi": "Tóc Dài Thẳng",
        "promptEn": "Straight Long Hair"
      },
      {
        "key": "fishtail_side_braid",
        "labelVi": "Tết Xương Cá Một Bên",
        "promptEn": "Fishtail Side Braid"
      },
      {
        "key": "dutch_side_braid",
        "labelVi": "Tết Hà Lan Một Bên",
        "promptEn": "Dutch Side Braid"
      },
      {
        "key": "messy_side_braid",
        "labelVi": "Tết Rối Một Bên",
        "promptEn": "Messy Side Braid"
      },
      {
        "key": "side_braid_crown",
        "labelVi": "Tết Vương Miện Một Bên",
        "promptEn": "Side Braid Crown"
      },
      {
        "key": "short_crop",
        "labelVi": "Tóc Tém",
        "promptEn": "Short Crop"
      },
      {
        "key": "undercut_pixie",
        "labelVi": "Pixie Cạo Gáy",
        "promptEn": "Undercut Pixie"
      },
      {
        "key": "shaggy_short_cut",
        "labelVi": "Tóc Ngắn Shag",
        "promptEn": "Shaggy Short Cut"
      },
      {
        "key": "two_block_haircut",
        "labelVi": "Tóc Two-Block",
        "promptEn": "Two-block Haircut"
      },
      {
        "key": "buzz_cut",
        "labelVi": "Tóc Húi Cua",
        "promptEn": "Buzz Cut"
      },
      {
        "key": "space_buns",
        "labelVi": "Búi Na Tra",
        "promptEn": "Space Buns"
      },
      {
        "key": "afro_curly_natural",
        "labelVi": "Tóc Xù Tự Nhiên",
        "promptEn": "Afro / Curly Natural"
      },
      {
        "key": "ponytail",
        "labelVi": "Tóc Đuôi Ngựa",
        "promptEn": "Ponytail"
      },
      {
        "key": "wolf_cut",
        "labelVi": "Tóc Wolf Cut",
        "promptEn": "Wolf Cut"
      },
      {
        "key": "shag_cut",
        "labelVi": "Tóc Shag",
        "promptEn": "Shag Cut"
      },
      {
        "key": "curtain_bangs",
        "labelVi": "Mái Rèm Cửa",
        "promptEn": "Curtain Bangs"
      }
    ]
  },
  {
    "id": "gazeDirection",
    "labelVi": "Hướng Nhìn",
    "labelEn": "Gaze Direction",
    "type": "single",
    "options": [
      {
        "key": "looking_straight",
        "labelVi": "Nhìn Thẳng",
        "promptEn": "Looking straight"
      },
      {
        "key": "looking_at_camera",
        "labelVi": "Nhìn Vào Máy Ảnh",
        "promptEn": "Looking at camera"
      },
      {
        "key": "looking_away",
        "labelVi": "Nhìn Đi Chỗ Khác",
        "promptEn": "Looking away"
      },
      {
        "key": "looking_up",
        "labelVi": "Nhìn Lên",
        "promptEn": "Looking up"
      },
      {
        "key": "looking_down",
        "labelVi": "Nhìn Xuống",
        "promptEn": "Looking down"
      },
      {
        "key": "looking_sideways",
        "labelVi": "Nhìn Nghiêng",
        "promptEn": "Looking sideways"
      },
      {
        "key": "over_the_shoulder_look",
        "labelVi": "Nhìn Qua Vai",
        "promptEn": "Over the shoulder look"
      },
      {
        "key": "close_up_face_pose",
        "labelVi": "Tạo Dáng Mặt Cận Cảnh",
        "promptEn": "Close-up face pose"
      },
      {
        "key": "profile_pose",
        "labelVi": "Tạo Dáng Nghiêng",
        "promptEn": "Profile pose"
      },
      {
        "key": "none",
        "labelVi": "Không Có",
        "promptEn": "None"
      }
    ]
  },
  {
    "id": "cameraAngle",
    "labelVi": "Góc Máy",
    "labelEn": "Camera Angle",
    "type": "single",
    "options": [
      {
        "key": "eye_level",
        "labelVi": "Ngang Tầm Mắt",
        "promptEn": "Eye-level"
      },
      {
        "key": "low_angle",
        "labelVi": "Góc Thấp",
        "promptEn": "Low-angle"
      },
      {
        "key": "high_angle",
        "labelVi": "Góc Cao",
        "promptEn": "High-angle"
      },
      {
        "key": "full_shot",
        "labelVi": "Toàn Cảnh",
        "promptEn": "Full shot"
      },
      {
        "key": "close_up",
        "labelVi": "Cận Cảnh",
        "promptEn": "Close-up"
      },
      {
        "key": "overhead",
        "labelVi": "Từ Trên Cao",
        "promptEn": "Overhead"
      },
      {
        "key": "dutch_angle",
        "labelVi": "Góc Nghiêng",
        "promptEn": "Dutch angle"
      },
      {
        "key": "action",
        "labelVi": "Hành Động",
        "promptEn": "Action"
      },
      {
        "key": "static_still",
        "labelVi": "Tĩnh",
        "promptEn": "Static / Still"
      },
      {
        "key": "group",
        "labelVi": "Nhóm",
        "promptEn": "Group"
      },
      {
        "key": "couple",
        "labelVi": "Cặp Đôi",
        "promptEn": "Couple"
      },
      {
        "key": "selfie",
        "labelVi": "Tự Sướng",
        "promptEn": "Selfie"
      },
      {
        "key": "telephoto",
        "labelVi": "Tele",
        "promptEn": "Telephoto"
      },
      {
        "key": "panorama",
        "labelVi": "Toàn Cảnh (Panorama)",
        "promptEn": "Panorama"
      },
      {
        "key": "medium_distance",
        "labelVi": "Khoảng Cách Trung Bình",
        "promptEn": "Medium distance"
      },
      {
        "key": "none",
        "labelVi": "Không Có",
        "promptEn": "None"
      }
    ]
  },
  {
    "id": "aspectRatio",
    "labelVi": "Tỷ Lệ Khung Hình",
    "labelEn": "Aspect Ratio",
    "type": "single",
    "options": [
      {
        "key": "default",
        "labelVi": "Mặc Định",
        "promptEn": "Default"
      },
      {
        "key": "ar_9_16",
        "labelVi": "9:16",
        "promptEn": "9:16"
      },
      {
        "key": "ar_16_9",
        "labelVi": "16:9",
        "promptEn": "16:9"
      },
      {
        "key": "ar_1_1",
        "labelVi": "1:1",
        "promptEn": "1:1"
      },
      {
        "key": "ar_3_4",
        "labelVi": "3:4",
        "promptEn": "3:4"
      }
    ]
  },
  {
    "id": "specialEffects",
    "labelVi": "Hiệu Ứng Đặc Biệt",
    "labelEn": "Special Effects",
    "type": "single",
    "options": [
      {
        "key": "bokeh",
        "labelVi": "Xóa Phông",
        "promptEn": "Bokeh"
      },
      {
        "key": "lens_flare",
        "labelVi": "Lóa Ống Kính",
        "promptEn": "Lens flare"
      },
      {
        "key": "film_grain",
        "labelVi": "Nhiễu Hạt Phim",
        "promptEn": "Film grain"
      },
      {
        "key": "vintage",
        "labelVi": "Cổ Điển",
        "promptEn": "Vintage"
      },
      {
        "key": "rim_light_edge_light",
        "labelVi": "Đèn Viền",
        "promptEn": "Rim light / Edge light"
      },
      {
        "key": "spotlight",
        "labelVi": "Đèn Sân Khấu",
        "promptEn": "Spotlight"
      },
      {
        "key": "fill_light",
        "labelVi": "Đèn Phụ",
        "promptEn": "Fill Light"
      },
      {
        "key": "key_light",
        "labelVi": "Đèn Chính",
        "promptEn": "Key Light"
      },
      {
        "key": "backlight_hair_light",
        "labelVi": "Đèn Tóc",
        "promptEn": "Backlight / Hair light"
      },
      {
        "key": "accent_light",
        "labelVi": "Đèn Nhấn",
        "promptEn": "Accent light"
      },
      {
        "key": "practical_light",
        "labelVi": "Ánh Sáng Thực Tế",
        "promptEn": "Practical light"
      },
      {
        "key": "motivated_light",
        "labelVi": "Ánh Sáng Có Chủ Đích",
        "promptEn": "Motivated light"
      },
      {
        "key": "none",
        "labelVi": "Không Có",
        "promptEn": "None"
      }
    ]
  },
  {
    "id": "imageQuality",
    "labelVi": "Chất Lượng Hình Ảnh",
    "labelEn": "Image Quality",
    "type": "multiple",
    "options": [
      {
        "key": "none",
        "labelVi": "Không Có",
        "promptEn": "None"
      },
      {
        "key": "iq_phase_one_xf_iq4_150mp",
        "labelVi": "Phase One XF IQ4 150MP",
        "promptEn": "Phase One XF IQ4 150MP"
      },
      {
        "key": "iq_schneider_80mm_f2_8",
        "labelVi": "Schneider Kreuznach 80mm f/2.8",
        "promptEn": "Schneider Kreuznach 80mm f/2.8"
      },
      {
        "key": "iq_iso_80",
        "labelVi": "ISO 80",
        "promptEn": "ISO 80"
      },
      {
        "key": "iq_iso_100",
        "labelVi": "ISO 100",
        "promptEn": "ISO 100"
      },
      {
        "key": "iq_1_1000s",
        "labelVi": "1/1000s",
        "promptEn": "1/1000s"
      },
      {
        "key": "iq_16_bit_raw",
        "labelVi": "16-bit RAW",
        "promptEn": "16-bit RAW"
      },
      {
        "key": "iq_151mp",
        "labelVi": "151MP",
        "promptEn": "151MP"
      },
      {
        "key": "iq_35mm_ls_f3_5",
        "labelVi": "35 mm LS f/3.5",
        "promptEn": "35 mm LS f/3.5"
      },
      {
        "key": "iq_110mm_ls_f2_8",
        "labelVi": "110 mm LS f/2.8",
        "promptEn": "110 mm LS f/2.8"
      },
      {
        "key": "iq_120mm_ls_f4",
        "labelVi": "120 mm LS f/4",
        "promptEn": "120 mm LS f/4"
      },
      {
        "key": "iq_240mm_ls_f4_5",
        "labelVi": "240 mm LS f/4.5",
        "promptEn": "240 mm LS f/4.5"
      },
      {
        "key": "iq_schneider_150mm_ls_f2_8",
        "labelVi": "Schneider Kreuznach 150 mm LS f/2.8",
        "promptEn": "Schneider Kreuznach 150 mm LS f/2.8"
      },
      {
        "key": "iq_sony_a7r_iv",
        "labelVi": "Sony a7R IV",
        "promptEn": "Sony a7R IV"
      },
      {
        "key": "iq_85mm_f1_4",
        "labelVi": "Ống Kính 85mm f/1.4",
        "promptEn": "85mm f/1.4 lens"
      },
      {
        "key": "iq_sony_alpha_ilce_1m2",
        "labelVi": "Sony-alpha-ilce-1m2",
        "promptEn": "Sony-alpha-ilce-1m2"
      },
      {
        "key": "iq_sony_fe_600mm_f4",
        "labelVi": "Sony FE 600mm f/4 GM OSS",
        "promptEn": "Sony FE 600mm f/4 GM OSS"
      },
      {
        "key": "iq_sony_fe_200_600mm",
        "labelVi": "Sony FE 200-600mm f/5.6-6.3 G OSS",
        "promptEn": "Sony FE 200-600mm f/5.6-6.3 G OSS"
      },
      {
        "key": "iq_sony_fe_70_200mm",
        "labelVi": "Sony FE 70-200mm f/2.8 GM OSS",
        "promptEn": "Sony FE 70-200mm f/2.8 GM OSS"
      },
      {
        "key": "iq_8k_editorial",
        "labelVi": "Chất Lượng Biên Tập 8K",
        "promptEn": "8K editorial quality"
      },
      {
        "key": "iq_high_res_surreal",
        "labelVi": "Ảnh Siêu Thực Độ Phân Giải Cao",
        "promptEn": "high-resolution surreal image"
      },
      {
        "key": "iq_hyper_realistic",
        "labelVi": "Siêu Chân Thực",
        "promptEn": "hyper-realistic"
      },
      {
        "key": "iq_ultra_detailed",
        "labelVi": "Siêu Chi Tiết",
        "promptEn": "ultra-detailed"
      },
      {
        "key": "iq_close_up_portrait",
        "labelVi": "Chân Dung Cận Cảnh",
        "promptEn": "close-up portrait"
      },
      {
        "key": "iq_razor_sharp",
        "labelVi": "Chi Tiết Sắc Như Dao Cạo",
        "promptEn": "razor-sharp details"
      },
      {
        "key": "iq_breathtaking",
        "labelVi": "Ngoạn Mục",
        "promptEn": "breathtaking"
      },
      {
        "key": "iq_ultrawide_landscape",
        "labelVi": "Ảnh Phong Cảnh Siêu Rộng",
        "promptEn": "ultra-wide landscape photograph"
      },
      {
        "key": "iq_hdr",
        "labelVi": "HDR (Dải Tương Phản Động Mở Rộng)",
        "promptEn": "HDR (High Dynamic Range )"
      },
      {
        "key": "iq_cinematic",
        "labelVi": "Điện Ảnh",
        "promptEn": "cinematic"
      },
      {
        "key": "iq_epic_scale",
        "labelVi": "Tỷ Lệ Hùng Vĩ",
        "promptEn": "epic scale"
      },
      {
        "key": "iq_high_detail",
        "labelVi": "Chi Tiết Cao",
        "promptEn": "high detail"
      },
      {
        "key": "iq_masterpiece",
        "labelVi": "Kiệt Tác",
        "promptEn": "masterpiece"
      },
      {
        "key": "iq_pro_studio_shot",
        "labelVi": "Ảnh Sản Phẩm Chuyên Nghiệp",
        "promptEn": "Professional studio product shot"
      },
      {
        "key": "iq_minimalist_selective_focus",
        "labelVi": "Phong Cách Tối Giản, Lấy Nét Chọn Lọc",
        "promptEn": "Minimalist style, selective focus"
      },
      {
        "key": "iq_shallow_dof",
        "labelVi": "Độ Sâu Trường Ảnh Nông",
        "promptEn": "shallow depth of field"
      },
      {
        "key": "iq_commercial_photography",
        "labelVi": "Nhiếp Ảnh Thương Mại",
        "promptEn": "commercial photography"
      },
      {
        "key": "iq_cyberpunk_aesthetic",
        "labelVi": "Thẩm Mỹ Cyberpunk",
        "promptEn": "Cyberpunk aesthetic"
      },
      {
        "key": "iq_moody_atmosphere",
        "labelVi": "Không Khí Trầm Lắng",
        "promptEn": "moody atmosphere"
      },
      {
        "key": "iq_cinematic_wide_shot",
        "labelVi": "Cảnh Rộng Điện Ảnh",
        "promptEn": "cinematic wide shot"
      },
      {
        "key": "iq_intricate_details",
        "labelVi": "Chi Tiết Phức Tạp",
        "promptEn": "intricate details"
      },
      {
        "key": "iq_unreal_engine_5",
        "labelVi": "Kết Xuất Bằng Unreal Engine 5",
        "promptEn": "rendered in Unreal Engine 5"
      },
      {
        "key": "iq_octane_render",
        "labelVi": "Kết Xuất Octane",
        "promptEn": "octane render"
      }
    ]
  }
];

export const STUDIO_OPTION_LOOKUP: Record<string, Record<string, StudioOptionItem>> = Object.fromEntries(
  STUDIO_CONTROL_GROUPS.map((g) => [
    g.id,
    Object.fromEntries(g.options.map((o) => [o.key, o])),
  ])
);

export function resolveOptionPromptEn(groupId: keyof StudioCustomizations, key: string): string {
  if (!key) return "";
  const found = STUDIO_OPTION_LOOKUP[groupId]?.[key];
  return found ? found.promptEn : key;
}

export function resolveOptionLabelVi(groupId: keyof StudioCustomizations, key: string): string {
  if (!key) return "";
  const found = STUDIO_OPTION_LOOKUP[groupId]?.[key];
  return found ? found.labelVi : key;
}
