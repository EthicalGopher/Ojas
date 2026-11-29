# Ojas - common project commands. Run `make` or `make help` to list them.

SHELL := /bin/bash
.DEFAULT_GOAL := help

ANDROID_DIR   := android
APP_ID        := com.sankhyah.expocameratest
VERSION       := $(shell node -p "require('./app.json').expo.version" 2>/dev/null || echo 0.0.0)
OUT_DIR       := build_output
RELEASE_APK   := $(ANDROID_DIR)/app/build/outputs/apk/release/app-release.apk
DEBUG_APK     := $(ANDROID_DIR)/app/build/outputs/apk/debug/app-debug.apk
KEYSTORE      := $(ANDROID_DIR)/app/ojas-release.keystore
KEYSTORE_PROPS:= $(ANDROID_DIR)/keystore.properties
KEY_ALIAS     := ojas
# One universal APK: runs on every Android phone and on x86 emulators.
APK_NAME  := ojas-v$(VERSION)-universal.apk
ARCH_FLAG := -PreactNativeArchitectures=armeabi-v7a,arm64-v8a,x86,x86_64

# Play App Bundle: only the ARM ABIs real phones use (Play serves each phone just its own ABI).
VERSION_CODE ?=
AAB_ABIS     := armeabi-v7a,arm64-v8a
RELEASE_AAB  := $(ANDROID_DIR)/app/build/outputs/bundle/release/app-release.aab
AAB_NAME     := ojas-v$(VERSION)-$(VERSION_CODE).aab
BUNDLETOOL   ?= bundletool

.PHONY: arena-athletes db-check uninstall help install start android web typecheck doctor check \
        keystore apk apk-debug aab aab-test install-apk run-apk logs clean clean-android \
        backend backend-install migrate tree-pose-engine tree-pose-test tree-pose-onnx \
        warrior2-engine warrior2-test warrior2-python-test warrior2-onnx pack-logic-test \
        juice-test moment-word-test theme-test lobby-test profile-test energy-test nutrition-test food-model food-data \
        arena fc1 arjun

help: ## Show this help
	@echo "Ojas v$(VERSION) - available commands:"
	@grep -E '^[a-zA-Z_-]+:.*?## ' $(MAKEFILE_LIST) | awk 'BEGIN {FS = ":.*?## "}; {printf "  \033[36m%-15s\033[0m %s\n", $$1, $$2}'
	@echo ""

# ---------- Development ----------

install: ## Install JS dependencies
	npm install

start: ## Start the Metro dev server (dev client)
	@scripts/ensure-signature.sh debug
	npx expo start --dev-client

android: ## Build & run a debug build on a connected device/emulator
	@scripts/ensure-signature.sh debug
	npx expo run:android

web: ## Run the web version
	npx expo start --web

# ---------- Quality ----------

typecheck: ## TypeScript type check
	npx tsc --noEmit -p .

doctor: ## Expo project health check
	npx expo-doctor

tree-pose-engine: ## Re-embed the Tree Pose JS engine into the app after editing it
	node scripts/gen-tree-pose-engine.js

tree-pose-onnx: ## Re-export the Tree Pose classifier (.pth -> int8 ONNX for offline on-device use)
	python3 backend/Pose/tree_pose/export_onnx.py

tree-pose-test: ## Run the Tree Pose geometry engine tests
	node backend/Pose/tree_pose/web/test/tree_pose_engine.test.js

warrior2-engine: ## Re-embed the Warrior II JS engine into the app after editing it
	node scripts/gen-warrior2-engine.js

warrior2-onnx: ## Re-export the Warrior II classifier (.pth -> int8 ONNX for offline on-device use)
	python3 backend/Pose/warrior_pose/export_onnx.py

warrior2-test: ## Run the Warrior II geometry engine tests
	node backend/Pose/warrior_pose/web/test/warrior2_engine.test.js

warrior2-python-test: ## Run the Warrior II Python biomechanical test suite
	/home/sankhyahrick/Python/bin/python3 backend/Pose/warrior_pose/test/test_warrior2_python.py

pack-logic-test: ## Run the Play asset pack logic tests (needs Node >= 22.18, which strips TypeScript types)
	@node -e "const [a,b]=process.versions.node.split('.').map(Number); process.exit(a>22||(a===22&&b>=18)?0:1)" || { echo "pack-logic-test needs Node >= 22.18 (found $$(node -v))"; exit 1; }
	node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON src/utils/assetPacksLogic.test.mjs

juice-test: ## Run the juice (sound/haptics/music) logic tests (Node >= 22.18)
	@node -e "const [a,b]=process.versions.node.split('.').map(Number); process.exit(a>22||(a===22&&b>=18)?0:1)" || { echo "$@ needs Node >= 22.18 (found $$(node -v))"; exit 1; }
	node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON src/juice/juiceLogic.test.mjs

# Food scan (Utilities). FOOD_SRC = the extracted roboflow_food_recognition folder from
# assets/models/roboflow_food_recognition.zip (models/, webapp/ and dataset/processed/valid are enough).
FOOD_SRC ?= assets/models/roboflow_food_recognition

food-model: ## Export the food detector (best.pt -> fp16-weight ONNX) + onnxruntime-web into assets/web/food; needs an APK rebuild
	python3 scripts/food_model/export_food_model.py $(FOOD_SRC)

food-data: ## Regenerate the food scan's nutrition and portion table (src/features/nutrition/foodData.generated.ts)
	python3 scripts/food_model/gen_food_data.py $(FOOD_SRC)

nutrition-test: ## Run the food scan logic and detector-decode tests (Node >= 22.18)
	@node -e "const [a,b]=process.versions.node.split('.').map(Number); process.exit(a>22||(a===22&&b>=18)?0:1)" || { echo "$@ needs Node >= 22.18 (found $$(node -v))"; exit 1; }
	node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON src/features/nutrition/nutritionLogic.test.mjs

BLENDER ?= $(HOME)/blender/blender

arena: ## Path-trace the match-intro arena plates in Blender (GPU) and encode them into the app assets; needs an APK rebuild
	$(BLENDER) -b -P scripts/blender/render_arena.py -- .arena-render
	scripts/blender/encode_plates.sh .arena-render

arena-athletes: ## Render the heroes onto the arena stage (every pairing) as the match intro's stills; needs an APK rebuild
	$(BLENDER) -b -P scripts/blender/render_arena.py -- .arena-render --athletes --samples 160
	scripts/blender/encode_plates.sh .arena-render

FC1_SRC ?= scripts/blender/.cache/ludovisions_FC1.glb

CLIPS_SRC = android/app/src/main/assets/web/avatars/ojas_female.glb
CLIPS_DIR = scripts/blender/.cache
# Mixamo clips (FBX, without skin) that replace the authored ones
MIXAMO ?= scripts/blender/.cache/mixamo
MIXAMO_SHARED = cheer=$(MIXAMO)/Cheering.fbx stand=$(MIXAMO)/StandingIdle.fbx idle=$(MIXAMO)/BreathingIdle.fbx rest=$(MIXAMO)/BreathingIdle.fbx squat=$(MIXAMO)/AirSquat.fbx,inplace ex_pushup=$(MIXAMO)/PushUp.fbx,inplace ex_situp=$(MIXAMO)/Situps.fbx,inplace ex_crunch=$(MIXAMO)/BicycleCrunch.fbx,inplace hero_move2=$(MIXAMO)/Victory.fbx
MEERA_MIXAMO = $(MIXAMO_SHARED) hero_idle=$(MIXAMO)/FastRun.fbx,inplace hero_move1=$(MIXAMO)/FastRun.fbx,inplace,x6
ARJUN_MIXAMO = $(MIXAMO_SHARED) hero_idle=$(MIXAMO)/Walking.fbx,inplace hero_world=$(MIXAMO)/Climbing.fbx,still,from=60,to=112 hero_move1=$(MIXAMO)/Climbing.fbx,still,from=60,to=112,x3

HERO_BASE ?= scripts/blender/.cache/hero_base
HERO_SCULPT ?= $(HERO_BASE)/male_body.ply
HERO_FBX ?= $(HERO_BASE)/male_body.fbx
AVATARS = android/app/src/main/assets/web/avatars

hero-prep: ## Prepare the user's anatomy sculpt (HERO_FBX, male_body.fbx) for the default hero: shape target, bake source, game mesh
	$(BLENDER) -b -P scripts/blender/hero_sculpt_prep.py -- $(HERO_FBX) $(HERO_BASE)

HERO_MIXAMO = $(MIXAMO_SHARED) hero_idle=$(MIXAMO)/BreathingIdle.fbx

hero: ## Build the default hero (the sculpt rigged on FC1's skeleton, yellow costume and gym kit painted like Veera: scripts/blender/hero_suit.py; HERO_TOON=1 for the old toon look) into the app assets; needs an APK rebuild
	@test -f $(HERO_BASE)/male_body_lo.ply || { echo "$(HERO_BASE)/male_body_lo.ply missing: run make hero-prep first"; exit 1; }
	magick -background none assets/logo-mark.svg -resize 1024x1024 $(HERO_BASE)/ojas_logo.png
	FC1_HERO=1 HERO_SCULPT=$(HERO_SCULPT) $(BLENDER) -b -P scripts/blender/build_fc1.py -- $(FC1_SRC) $(CLIPS_DIR)/clips_meera.glb $(AVATARS)/hero.glb $(HERO_MIXAMO)

hero-gym: ## Render the default hero's gym (his world, painted like Veera's renders): hero page and lobby plates, and the VS screen's plate; needs an APK rebuild
	$(BLENDER) -b -P scripts/blender/render_gym.py -- assets/video/hero_gym.jpg --size 1920x1080 --spot 0.5,0.86,0.66 --look painted
	$(BLENDER) -b -P scripts/blender/render_gym.py -- assets/video/hero_gym_lobby.jpg --size 1920x1080 --spot 0.37,0.93,0.74 --look painted
	$(BLENDER) -b -P scripts/blender/render_gym.py -- scripts/blender/hero_vs_plate.jpg --size 1200x1080 --spot 0.5,0.96,0.88 --look painted

hero-art: ## Render the default hero's card, VS stand art, shop thumbnail (standing) and VS scene (him in his painted gym) from hero.glb; needs an APK rebuild
	$(BLENDER) -b -P scripts/blender/render_hero_card.py -- $(AVATARS)/hero.glb hero_idle 1 $(AVATARS)/hero_card.png --yaw 18
	$(BLENDER) -b -P scripts/blender/render_hero_card.py -- $(AVATARS)/hero.glb hero_idle 1 $(AVATARS)/hero_stand.png --yaw 0
	magick $(AVATARS)/hero_card.png -crop 720x840+0+40 +repage -resize 192x224 $(AVATARS)/hero.png
	$(BLENDER) -b -P scripts/blender/render_gym.py -- $(AVATARS)/hero_vs.jpg --size 1200x1080 --spot 0.5,0.96,0.88 --look painted --hero $(AVATARS)/hero.glb

fc1: ## Build the base character (Meera) with her own clips from the FC1 download into the app assets; needs an APK rebuild
	$(BLENDER) -b -P scripts/blender/author_hero_clips.py -- $(CLIPS_SRC) meera $(CLIPS_DIR)/clips_meera.glb
	$(BLENDER) -b -P scripts/blender/build_fc1.py -- $(FC1_SRC) $(CLIPS_DIR)/clips_meera.glb android/app/src/main/assets/web/avatars/ojas_fc1.glb $(MEERA_MIXAMO)

BRAWLER_MIXAMO = $(MIXAMO_SHARED) hero_idle=$(MIXAMO)/StandingIdle.fbx hero_move1=$(MIXAMO)/Flex.fbx

brawler: ## Build the brawler (FC1 body, painted look, own hair/clothes/armour: scripts/blender/brawler_shape.py) into the app assets; needs an APK rebuild
	FC1_BRAWLER=1 $(BLENDER) -b -P scripts/blender/build_fc1.py -- $(FC1_SRC) $(CLIPS_DIR)/clips_meera.glb $(AVATARS)/brawler.glb $(BRAWLER_MIXAMO)

brawler-art: ## Render Veera's card, stand art, shop thumbnail and VS scene from brawler.glb; needs an APK rebuild
	$(BLENDER) -b -P scripts/blender/render_hero_card.py -- $(AVATARS)/brawler.glb hero_move1 40 $(AVATARS)/brawler_card.png --yaw 20
	$(BLENDER) -b -P scripts/blender/render_hero_card.py -- $(AVATARS)/brawler.glb hero_idle 1 $(AVATARS)/brawler_stand.png --yaw 0
	magick $(AVATARS)/brawler_card.png -crop 720x840+0+40 +repage -resize 192x224 $(AVATARS)/brawler.png
	$(BLENDER) -b -P scripts/blender/render_arcane.py -- $(AVATARS)/brawler.glb $(AVATARS)/brawler_vs.jpg --clip hero_idle --yaw 15 --size 1200x1080 --mood golden

ARJUN_SRC ?= scripts/blender/.cache/survival_character

arjun: ## Build Arjun with his own clips from the Survival Character FBX + textures into the app assets; needs an APK rebuild
	$(BLENDER) -b -P scripts/blender/author_hero_clips.py -- $(CLIPS_SRC) arjun $(CLIPS_DIR)/clips_arjun.glb
	$(BLENDER) -b -P scripts/blender/build_arjun.py -- $(ARJUN_SRC)/Survival_Character.fbx $(ARJUN_SRC)/textures $(CLIPS_DIR)/clips_arjun.glb android/app/src/main/assets/web/avatars/arjun.glb $(ARJUN_MIXAMO)

ARJUN_VERSIONS = scripts/blender/.cache/arjun_versions

arjun-stage1: ## Arjun improvement stage 1 (helper bones + 4-weight fit) into $(ARJUN_VERSIONS)/arjun_v1_deform.glb; app assets untouched
	@mkdir -p $(ARJUN_VERSIONS)
	$(BLENDER) -b -P scripts/blender/build_arjun.py -P scripts/blender/arjun_improve/stage1_deform.py -- $(ARJUN_SRC)/Survival_Character.fbx $(ARJUN_SRC)/textures $(CLIPS_DIR)/clips_arjun.glb $(ARJUN_VERSIONS)/arjun_v0_build.glb $(ARJUN_MIXAMO)

arjun-stage2: ## Arjun stages 1+2 (deformation, then facial shape keys) into $(ARJUN_VERSIONS)/arjun_v2_face.glb; app assets untouched
	@mkdir -p $(ARJUN_VERSIONS)
	$(BLENDER) -b -P scripts/blender/build_arjun.py -P scripts/blender/arjun_improve/stage1_deform.py -P scripts/blender/arjun_improve/stage2_face.py -- $(ARJUN_SRC)/Survival_Character.fbx $(ARJUN_SRC)/textures $(CLIPS_DIR)/clips_arjun.glb $(ARJUN_VERSIONS)/arjun_v0_build.glb $(ARJUN_MIXAMO)

arjun-stage3: ## Arjun stages 1-3 (+ hair / mouth / bone reduction, LODs) into $(ARJUN_VERSIONS)/arjun_v3_*.glb; app assets untouched
	@mkdir -p $(ARJUN_VERSIONS)
	$(BLENDER) -b -P scripts/blender/build_arjun.py -P scripts/blender/arjun_improve/stage1_deform.py -P scripts/blender/arjun_improve/stage2_face.py -P scripts/blender/arjun_improve/stage3_perf.py -- $(ARJUN_SRC)/Survival_Character.fbx $(ARJUN_SRC)/textures $(CLIPS_DIR)/clips_arjun.glb $(ARJUN_VERSIONS)/arjun_v0_build.glb $(ARJUN_MIXAMO)

# KTX-Software (toktx), from github.com/KhronosGroup/KTX-Software/releases (Linux x86_64 tar.bz2, unpacked)
KTX_SOFTWARE ?= scripts/blender/.cache/KTX-Software-4.4.2-Linux-x86_64

arjun-stage4: ## Arjun stage 4: KTX2 (Basis) GPU-compressed textures from the stage-3 build into $(ARJUN_VERSIONS)/arjun_v4_ktx2.glb (needs toktx)
	@test -x $(KTX_SOFTWARE)/bin/toktx || { echo "toktx not found in $(KTX_SOFTWARE)/bin (set KTX_SOFTWARE)"; exit 1; }
	$(BLENDER) -b $(ARJUN_VERSIONS)/arjun_v3_perf.blend -P scripts/blender/arjun_improve/stage4_textures.py -- $(KTX_SOFTWARE) $(ARJUN_VERSIONS)/arjun_v4_ktx2.glb

arjun-stage5: ## Arjun stage 5: rebuilt to match his film (clothes' textures, hair volume), KTX2, into $(ARJUN_VERSIONS)/arjun_v5_film.glb (needs opencv, toktx)
	python scripts/blender/arjun_improve/film_textures.py $(ARJUN_VERSIONS)/arjun_v3_perf.glb scripts/blender/.cache/arjun_film_tex
	$(BLENDER) -b $(ARJUN_VERSIONS)/arjun_v3_perf.blend -P scripts/blender/arjun_improve/stage5_film.py -- scripts/blender/.cache/arjun_film_tex $(ARJUN_VERSIONS)/arjun_v5_film.blend
	$(BLENDER) -b $(ARJUN_VERSIONS)/arjun_v5_film.blend -P scripts/blender/arjun_improve/stage4_textures.py -- $(KTX_SOFTWARE) $(ARJUN_VERSIONS)/arjun_v5_film.glb

arjun-stage6: ## Arjun stage 6: his face reshaped toward his film (after arjun-stage5), KTX2, into $(ARJUN_VERSIONS)/arjun_v6_face.glb
	$(BLENDER) -b $(ARJUN_VERSIONS)/arjun_v5_film.blend -P scripts/blender/arjun_improve/stage6_face.py -- $(ARJUN_VERSIONS)/arjun_v6_face.blend
	$(BLENDER) -b $(ARJUN_VERSIONS)/arjun_v6_face.blend -P scripts/blender/arjun_improve/stage4_textures.py -- $(KTX_SOFTWARE) $(ARJUN_VERSIONS)/arjun_v6_face.glb

helper-bones-test: ## Check the match page's helper-bone solver against the Blender bake (needs make arjun-stage1; Node >= 22.18)
	node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON src/features/match/helperBones.test.mjs

face-test: ## Check the face driver on Arjun's morph targets (make arjun-stage2 or the app's arjun.glb; Node >= 22.18)
	node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON src/features/avatar/face.test.mjs

moment-word-test: ## Run the MomentWord layout tests (Node >= 22.18)
	@node -e "const [a,b]=process.versions.node.split('.').map(Number); process.exit(a>22||(a===22&&b>=18)?0:1)" || { echo "$@ needs Node >= 22.18 (found $$(node -v))"; exit 1; }
	node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON src/components/game/momentWordLayout.test.mjs

theme-test: ## Run the theme contrast and typography tests (Node >= 22.18)
	@node -e "const [a,b]=process.versions.node.split('.').map(Number); process.exit(a>22||(a===22&&b>=18)?0:1)" || { echo "$@ needs Node >= 22.18 (found $$(node -v))"; exit 1; }
	node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON src/theme/theme.test.mjs

lobby-test: ## Run the lobby logic tests (Node >= 22.18)
	@node -e "const [a,b]=process.versions.node.split('.').map(Number); process.exit(a>22||(a===22&&b>=18)?0:1)" || { echo "$@ needs Node >= 22.18 (found $$(node -v))"; exit 1; }
	node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON src/screens/lobbyLogic.test.mjs

profile-test: ## Run the profile read logic tests (Node >= 22.18)
	node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON src/store/profileMerge.test.mjs

energy-test: ## Run the match energy logic tests (Node >= 22.18)
	node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON src/utils/energyLogic.test.mjs

check: typecheck pack-logic-test juice-test moment-word-test theme-test lobby-test profile-test energy-test nutrition-test ## Run all checks (typecheck + logic tests + expo-doctor)
	-npx expo-doctor

# ---------- Android release ----------

keystore: ## Create the production signing key (one time - BACK IT UP!)
	@if [ -f "$(KEYSTORE)" ]; then echo "Keystore already exists at $(KEYSTORE) - refusing to overwrite."; exit 1; fi
	@PASS=$$(openssl rand -base64 24 | tr -dc 'A-Za-z0-9' | head -c 24); \
	keytool -genkeypair -v -storetype PKCS12 -keystore "$(KEYSTORE)" -alias "$(KEY_ALIAS)" \
		-keyalg RSA -keysize 2048 -validity 10000 \
		-storepass "$$PASS" -keypass "$$PASS" \
		-dname "CN=Ojas, OU=Mobile, O=Ojas, C=IN" >/dev/null 2>&1 || { echo "keytool failed"; exit 1; }; \
	printf "storeFile=ojas-release.keystore\nstorePassword=%s\nkeyAlias=$(KEY_ALIAS)\nkeyPassword=%s\n" "$$PASS" "$$PASS" > "$(KEYSTORE_PROPS)"; \
	chmod 600 "$(KEYSTORE_PROPS)" "$(KEYSTORE)"; \
	echo "Created $(KEYSTORE) and $(KEYSTORE_PROPS)."; \
	echo "IMPORTANT: back up BOTH files somewhere safe. Losing them means you can never update the app on Play Store."

apk: ## Build the universal production APK -> build_output/
	@if [ ! -f "$(KEYSTORE_PROPS)" ]; then echo "WARNING: no release key - APK will be signed with the DEBUG key. Run 'make keystore' first."; fi
	cd $(ANDROID_DIR) && ./gradlew assembleRelease $(ARCH_FLAG)
	@mkdir -p $(OUT_DIR)
	cp $(RELEASE_APK) $(OUT_DIR)/$(APK_NAME)
	@echo "Release APK: $(OUT_DIR)/$(APK_NAME) ($$(du -h $(OUT_DIR)/$(APK_NAME) | cut -f1), built $$(date '+%d %b %H:%M'))"

apk-debug: ## Build a debug APK -> build_output/
	cd $(ANDROID_DIR) && ./gradlew assembleDebug $(ARCH_FLAG)
	@mkdir -p $(OUT_DIR)
	cp $(DEBUG_APK) $(OUT_DIR)/ojas-v$(VERSION)-debug.apk

aab: ## Build the Play App Bundle (needs VERSION_CODE=n) -> build_output/
	@test -n "$(VERSION_CODE)" || { echo "Set VERSION_CODE=<n>: Play rejects a repeated versionCode. Example: make aab VERSION_CODE=2"; exit 1; }
	@if [ ! -f "$(KEYSTORE_PROPS)" ]; then echo "WARNING: no release key - the bundle will be signed with the DEBUG key and Play will reject it. Run 'make keystore' first."; fi
	cd $(ANDROID_DIR) && ./gradlew bundleRelease -PversionCode=$(VERSION_CODE) -PreactNativeArchitectures=$(AAB_ABIS) -PabiFilters=$(AAB_ABIS)
	BUNDLETOOL=$(BUNDLETOOL) scripts/check-aab.sh $(RELEASE_AAB) $(VERSION_CODE) $(AAB_ABIS)
	@mkdir -p $(OUT_DIR)
	cp $(RELEASE_AAB) $(OUT_DIR)/$(AAB_NAME)
	@echo "App Bundle: $(OUT_DIR)/$(AAB_NAME) ($$(du -h $(OUT_DIR)/$(AAB_NAME) | cut -f1), built $$(date '+%d %b %H:%M'))"

aab-test: ## Build a test bundle (x86_64 + arm64, versionCode 1) and install it on the emulator via bundletool --local-testing
	BUNDLETOOL=$(BUNDLETOOL) ANDROID_DIR=$(ANDROID_DIR) OUT_DIR=$(OUT_DIR) scripts/aab-test.sh

install-apk: ## Install the universal APK on the connected device (adb)
	@scripts/ensure-signature.sh release
	adb install -r $(OUT_DIR)/$(APK_NAME)

run-apk: install-apk ## Install and launch the universal APK
	adb shell monkey -p $(APP_ID) -c android.intent.category.LAUNCHER 1 >/dev/null

uninstall: ## Remove the app from the connected device
	adb uninstall $(APP_ID)

logs: ## Stream app logs from the device
	adb logcat --pid=$$(adb shell pidof -s $(APP_ID)) '*:W' ReactNativeJS:V

clean-android: ## Clean the Android native build outputs
	@# Not `gradlew clean`: with the New Architecture it deletes libraries' generated codegen
	@# before the app's CMake clean re-configures against it, which fails. Delete outputs directly.
	rm -rf $(ANDROID_DIR)/app/build $(ANDROID_DIR)/app/.cxx $(ANDROID_DIR)/build
	find node_modules -path '*/android/build' -type d -prune -exec rm -rf {} + 2>/dev/null || true
	find node_modules -path '*/android/.cxx' -type d -prune -exec rm -rf {} + 2>/dev/null || true
	@echo "Android build outputs removed."

clean: clean-android ## Clean build outputs and Metro cache
	rm -rf $(OUT_DIR) .expo dist web-build

# ---------- Backend & database ----------

backend-install: ## Install Python backend dependencies
	pip install -r backend/requirements.txt

backend: ## Run the matchmaking/pose backend on :8000
	cd backend && python3 server.py

migrate: ## Apply Supabase migrations to the linked project (needs `supabase login`)
	npx supabase db push --remote

SUPABASE_URL := https://locsjrjekkyjbeapgreu.supabase.co
SUPABASE_KEY  = $(shell grep -o "sb_publishable_[A-Za-z0-9_]*" src/utils/supabase.ts)

db-check: ## Check the live database for missing columns/tables the app needs
	@for c in daily_challenges admin is_admin news_last_seen_at daily_calories; do \
	  r=$$(curl -s "$(SUPABASE_URL)/rest/v1/profiles?select=$$c&limit=1" -H "apikey: $(SUPABASE_KEY)"); \
	  case "$$r" in *"does not exist"*) echo "MISSING column profiles.$$c";; *) echo "ok      column profiles.$$c";; esac; \
	done
	@r=$$(curl -s "$(SUPABASE_URL)/rest/v1/news?select=id&limit=1" -H "apikey: $(SUPABASE_KEY)"); \
	  case "$$r" in *PGRST205*) echo "MISSING table news";; *) echo "ok      table news";; esac
	@r=$$(curl -s "$(SUPABASE_URL)/rest/v1/meal_logs?select=id&limit=1" -H "apikey: $(SUPABASE_KEY)"); \
	  case "$$r" in *PGRST205*) echo "MISSING table meal_logs";; *) echo "ok      table meal_logs";; esac
	@echo "If anything is MISSING: run supabase/apply_pending.sql in Supabase Dashboard -> SQL Editor."
