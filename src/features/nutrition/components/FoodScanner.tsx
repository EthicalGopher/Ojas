import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  Image,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  TextInput,
  useWindowDimensions,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { WebView, type WebViewMessageEvent } from 'react-native-webview';
import * as ImagePicker from 'expo-image-picker';
import { ArrowLeft, Camera, Check, ImageIcon, Minus, Plus, RotateCcw, Save, Search, Trash2, Utensils, X } from 'lucide-react-native';
import { GameButton, GText, Panel } from '../../../components/game';
import { showAlert } from '../../../components/alert';
import { juice } from '../../../juice/juice';
import { useUserStore } from '../../../store/userStore';
import { useColors } from '../../../theme';
import { deleteMeal, fetchMealsForDay, saveMeal } from '../../../utils/mealLogService';
import { FOODS } from '../foodData.generated';
import { FOOD_SCANNER_HTML } from '../foodScannerHtml';
import {
  MEAL_LABELS,
  MEAL_TYPES,
  NUTRIENT_META,
  REFERENCE_DAILY_KCAL,
  buildMeal,
  localDateKey,
  mealForHour,
  mealTotals,
  type MealEntry,
  type MealType,
  formatNutrient,
  nutrientsFor,
  plateTotals,
  portionLabel,
  quantityLabel,
  searchFoods,
  servingStep,
  stepServings,
  groupDetections,
  type FoodDetection,
  type FoodInfo,
  type NutrientKey,
  type PlateItem,
} from '../nutritionLogic';

type ModelState = 'loading' | 'ready' | 'failed';
type Phase = 'pick' | 'detecting' | 'result';

interface ScanImage {
  uri: string;
  width: number;
  height: number;
}

const DETECT_TIMEOUT_MS = 45000;
const MINOR_NUTRIENTS: NutrientKey[] = ['protein', 'carbohydrates', 'total_fat', 'dietary_fibre', 'sugar', 'sodium'];

/** Food scan (Utilities): photo of a plate -> on-device food detection -> calories and nutrients per item. */
export const FoodScanner: React.FC<{ visible: boolean; onClose: () => void }> = ({ visible, onClose }) => {
  const c = useColors();
  const insets = useSafeAreaInsets();
  const { width, height } = useWindowDimensions();
  const wide = width > height && width >= 640;

  const webRef = useRef<WebView>(null);
  const pageLoaded = useRef(false);
  const pending = useRef<{ id: string; dataUrl: string } | null>(null);
  const activeId = useRef<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const [model, setModel] = useState<ModelState>('loading');
  const [webKey, setWebKey] = useState(0);
  const [phase, setPhase] = useState<Phase>('pick');
  const [image, setImage] = useState<ScanImage | null>(null);
  const [detections, setDetections] = useState<FoodDetection[]>([]);
  const [items, setItems] = useState<PlateItem[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const [query, setQuery] = useState('');

  const totals = useMemo(() => plateTotals(items, FOODS), [items]);

  // ---- meal log ----
  const userId: string | undefined = useUserStore((s) => s.user?.id);
  const burnedToday = useUserStore((s) => s.profile?.daily_calories?.[localDateKey(new Date())]?.calories ?? 0);
  const [meals, setMeals] = useState<MealEntry[]>([]);
  const [mealsError, setMealsError] = useState<string | null>(null);
  const [mealType, setMealType] = useState<MealType>(() => mealForHour(new Date().getHours()));
  const [saving, setSaving] = useState(false);
  /** The plate as it was when saved; editing it again re-enables Save. */
  const [savedPlate, setSavedPlate] = useState<string | null>(null);
  const plateKey = useMemo(() => JSON.stringify(items.map((i) => [i.foodId, i.servings])), [items]);
  const isSaved = savedPlate === plateKey && items.length > 0;

  const loadMeals = useCallback(async () => {
    const { meals: list, error } = await fetchMealsForDay(userId, localDateKey(new Date()));
    setMeals(list);
    setMealsError(error ? 'Could not load today’s meals.' : null);
  }, [userId]);

  useEffect(() => {
    if (visible) loadMeals();
  }, [visible, loadMeals]);

  const onSave = async () => {
    const now = new Date();
    const meal = buildMeal(items, FOODS, mealType, localDateKey(now), now.toISOString());
    if (!meal || saving) return;
    setSaving(true);
    const { error } = await saveMeal(userId, meal);
    setSaving(false);
    if (error) {
      console.warn('[FoodScanner] meal not saved:', error);
      showAlert('Could not save the meal', 'Check your connection and try again.');
      return;
    }
    juice.play('quest_done');
    setSavedPlate(plateKey);
    loadMeals();
  };

  const onDeleteMeal = (entry: MealEntry) => {
    showAlert('Delete this meal?', `${MEAL_LABELS[entry.meal]}, ${formatNutrient('calories', entry.calories)} kcal`, [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Delete',
        style: 'destructive',
        onPress: async () => {
          const { error } = await deleteMeal(userId, entry.id);
          if (error) showAlert('Could not delete the meal', 'Try again in a moment.');
          else setSavedPlate(null); // the plate on screen can be saved again
          loadMeals();
        },
      },
    ]);
  };

  const clearTimer = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
  };

  const reset = useCallback(() => {
    clearTimer();
    activeId.current = null;
    pending.current = null;
    setPhase('pick');
    setImage(null);
    setDetections([]);
    setItems([]);
    setSelected(null);
    setSearchOpen(false);
    setQuery('');
    setSavedPlate(null);
    setMealType(mealForHour(new Date().getHours()));
  }, []);

  useEffect(() => {
    if (!visible) reset();
    return clearTimer;
  }, [visible, reset]);

  const inject = (id: string, dataUrl: string) => {
    webRef.current?.injectJavaScript(`window.__foodDetect(${JSON.stringify(id)}, ${JSON.stringify(dataUrl)}); true;`);
  };

  /** A failed scan goes back to the start (the photo's items were already cleared when it began). */
  const failDetect = (message: string) => {
    clearTimer();
    activeId.current = null;
    pending.current = null;
    setImage(null);
    setDetections([]);
    setPhase('pick');
    showAlert('Food scan', message);
  };

  const startDetect = (dataUrl: string, preview: ScanImage) => {
    const id = String(Date.now());
    activeId.current = id;
    setImage(preview);
    setDetections([]);
    setItems([]);
    setSelected(null);
    setPhase('detecting');
    clearTimer();
    timer.current = setTimeout(() => {
      if (activeId.current === id) failDetect('That took too long. Try again, or add the food by hand.');
    }, DETECT_TIMEOUT_MS);
    if (pageLoaded.current) inject(id, dataUrl);
    else pending.current = { id, dataUrl };
  };

  const pickPhoto = async (source: 'camera' | 'library') => {
    juice.play('tap');
    try {
      const perm =
        source === 'camera' ? await ImagePicker.requestCameraPermissionsAsync() : await ImagePicker.requestMediaLibraryPermissionsAsync();
      if (!perm.granted) {
        showAlert('Permission needed', source === 'camera' ? 'Allow camera access to photograph your food.' : 'Allow photo access to pick a food photo.');
        return;
      }
      const options: ImagePicker.ImagePickerOptions = { mediaTypes: ['images'], quality: 0.8, base64: true, exif: false };
      const result = source === 'camera' ? await ImagePicker.launchCameraAsync(options) : await ImagePicker.launchImageLibraryAsync(options);
      const asset = result.canceled ? null : result.assets?.[0];
      if (!asset) return;
      if (!asset.base64) {
        showAlert('Food scan', 'Could not read that photo. Try another one.');
        return;
      }
      startDetect(`data:${asset.mimeType || 'image/jpeg'};base64,${asset.base64}`, { uri: asset.uri, width: asset.width, height: asset.height });
    } catch (e: any) {
      showAlert('Food scan', e?.message || 'Could not open the photo.');
    }
  };

  const onMessage = (event: WebViewMessageEvent) => {
    let msg: any;
    try {
      msg = JSON.parse(event.nativeEvent.data);
    } catch {
      return;
    }
    if (msg.type === 'ready') setModel('ready');
    else if (msg.type === 'error' && msg.stage === 'load') {
      console.warn('[FoodScanner] model load failed:', msg.message);
      setModel('failed');
      if (activeId.current) failDetect('The food model could not start on this phone.');
    } else if (msg.type === 'error' && msg.id === activeId.current) {
      console.warn('[FoodScanner] detection failed:', msg.message);
      failDetect('Could not scan that photo. Try another one, or add the food by hand.');
    } else if (msg.type === 'result' && msg.id === activeId.current) {
      clearTimer();
      activeId.current = null;
      const dets: FoodDetection[] = Array.isArray(msg.detections) ? msg.detections : [];
      setImage({ uri: msg.image, width: msg.width, height: msg.height });
      setDetections(dets);
      setItems(groupDetections(dets, FOODS));
      setPhase('result');
      juice.play(dets.length ? 'quest_done' : 'tap');
    }
  };

  const retryModel = () => {
    pageLoaded.current = false;
    setModel('loading');
    setWebKey((k) => k + 1);
  };

  // ---- plate editing ----
  const changeServings = (key: string, direction: 1 | -1) => {
    juice.play('tap');
    setItems((list) => list.map((it) => (it.key === key ? { ...it, servings: stepServings(FOODS[it.foodId], it.servings, direction) } : it)));
  };

  const removeItem = (key: string) => {
    juice.play('toggle');
    setItems((list) => list.filter((it) => it.key !== key));
    if (selected === key) setSelected(null);
  };

  const snap = (food: FoodInfo, servings: number) => {
    const step = servingStep(food);
    return Math.max(step, Math.round(servings / step) * step);
  };

  /** "Not right?": the line becomes another food; merges into that food's line if it is already listed. */
  const swapFood = (key: string, foodId: number) => {
    juice.play('toggle');
    setItems((list) => {
      const item = list.find((it) => it.key === key);
      if (!item) return list;
      const food = FOODS[foodId];
      const other = list.find((it) => it.foodId === foodId && it.key !== key);
      if (other) {
        return list
          .filter((it) => it.key !== key)
          .map((it) =>
            it.key === other.key
              ? { ...it, servings: snap(food, it.servings + item.servings), detections: [...it.detections, ...item.detections] }
              : it,
          );
      }
      const alts = [item.foodId, ...item.alts.filter((id) => id !== foodId)].slice(0, 3);
      return list.map((it) => (it.key === key ? { ...it, foodId, servings: snap(food, it.servings), alts } : it));
    });
  };

  /** The search always starts empty (back or close leaves the old text behind otherwise). */
  const openSearch = () => {
    juice.play('tap');
    setQuery('');
    setSearchOpen(true);
  };

  const addFood = (food: FoodInfo) => {
    juice.play('tap');
    setItems((list) => {
      const existing = list.find((it) => it.foodId === food.id);
      if (existing) return list.map((it) => (it === existing ? { ...it, servings: stepServings(food, it.servings, 1) } : it));
      return [...list, { key: `add-${food.id}-${Date.now()}`, foodId: food.id, servings: 1, detections: [], alts: [] }];
    });
    setSearchOpen(false);
    setQuery('');
    if (phase === 'pick') setPhase('result');
  };

  // ---- photo with boxes ----
  const photoMaxW = wide ? width * 0.5 - 32 : width - 32;
  const photoMaxH = wide ? height - insets.top - insets.bottom - 120 : height * 0.42;
  const photoScale = image ? Math.min(photoMaxW / image.width, photoMaxH / image.height) : 1;
  const selectedDets = new Set(items.find((it) => it.key === selected)?.detections ?? []);
  const shownDets = new Set(items.flatMap((it) => it.detections));

  const renderPhoto = () =>
    image && (
      <View style={[styles.photo, { width: image.width * photoScale, height: image.height * photoScale, borderColor: c.edge }]}>
        <Image source={{ uri: image.uri }} style={StyleSheet.absoluteFill} resizeMode="stretch" />
        {phase === 'result' &&
          detections.map((d, i) => {
            if (!shownDets.has(i)) return null;
            const item = items.find((it) => it.detections.includes(i));
            const on = selectedDets.has(i);
            const [x1, y1, x2, y2] = d.box;
            return (
              <Pressable
                key={i}
                onPress={() => item && setSelected(on ? null : item.key)}
                style={[
                  styles.box,
                  {
                    left: x1 * photoScale,
                    top: y1 * photoScale,
                    width: (x2 - x1) * photoScale,
                    height: (y2 - y1) * photoScale,
                    borderColor: on ? c.accentFrom : 'rgba(255,255,255,0.9)',
                    borderWidth: on ? 3 : 2,
                  },
                ]}
              >
                <View style={[styles.boxTag, { backgroundColor: on ? c.accentFrom : 'rgba(10,18,32,0.75)' }]}>
                  <GText variant="label" size={11} numberOfLines={1} style={{ color: '#FFFFFF' }}>
                    {item ? FOODS[item.foodId]?.name : FOODS[d.classId]?.name}
                  </GText>
                </View>
              </Pressable>
            );
          })}
        {phase === 'detecting' && (
          <View style={[StyleSheet.absoluteFill, styles.photoBusy]}>
            <ActivityIndicator size="large" color="#FFFFFF" />
            <GText variant="bodyStrong" style={{ color: '#FFFFFF', marginTop: 8 }}>
              {model === 'ready' ? 'Finding food…' : 'Getting the food model ready…'}
            </GText>
          </View>
        )}
      </View>
    );

  // ---- sections ----
  const renderPick = () => (
    <Panel tone="raised" radius={20} padding={20} style={{ alignItems: 'center', gap: 12 }}>
      <View style={[styles.bigIcon, { backgroundColor: c.surfaceHi, borderColor: c.edge }]}>
        <Utensils size={36} color={c.accent} />
      </View>
      <GText variant="title" style={{ textAlign: 'center' }}>What's on your plate?</GText>
      <GText variant="body" tone="muted" style={{ textAlign: 'center' }}>
        Take a photo of your food. Ojas spots each dish and adds up the calories, protein, carbs and fat.
      </GText>
      <View style={[styles.pickButtons, wide && { flexDirection: 'row' }]}>
        <GameButton label="Take photo" icon={Camera} size="md" onPress={() => pickPhoto('camera')} />
        <GameButton label="Choose photo" icon={ImageIcon} size="md" variant="secondary" onPress={() => pickPhoto('library')} />
      </View>
      <Pressable onPress={openSearch} hitSlop={8} accessibilityRole="button">
        <GText variant="bodyStrong" tone="accent">Add food by hand</GText>
      </Pressable>
      <GText variant="caption" tone="muted" style={{ textAlign: 'center' }}>
        Best results: shoot from above, in good light, with the whole plate in the frame. Works offline.
      </GText>
      {model === 'loading' && <GText variant="caption" tone="dim">Getting the food model ready…</GText>}
      {model === 'failed' && (
        <Pressable onPress={retryModel} style={styles.inlineRow} accessibilityRole="button">
          <RotateCcw size={14} color={c.accent} />
          <GText variant="caption" tone="accent">The food model did not start. Tap to retry.</GText>
        </Pressable>
      )}
    </Panel>
  );

  const renderTotals = () => {
    const share = Math.round((totals.calories / REFERENCE_DAILY_KCAL) * 100);
    return (
      <Panel tone="raised" radius={20} padding={16} style={{ gap: 10 }}>
        <View style={styles.inlineRow}>
          <GText variant="number" tone="accent">{formatNutrient('calories', totals.calories)}</GText>
          <GText variant="bodyStrong" style={{ marginLeft: 6 }}>kcal</GText>
          <View style={{ flex: 1 }} />
          <GText variant="caption" tone="muted">≈ {share}% of a {REFERENCE_DAILY_KCAL.toLocaleString()} kcal day</GText>
        </View>
        <View style={styles.nutrientGrid}>
          {MINOR_NUTRIENTS.map((k) => (
            <View key={k} style={[styles.nutrientCell, { backgroundColor: c.surfaceHi, borderColor: c.edge }]}>
              <GText variant="title" size={17}>
                {formatNutrient(k, totals[k])}
                <GText variant="caption" tone="muted"> {NUTRIENT_META[k].unit}</GText>
              </GText>
              <GText variant="caption" tone="muted">{NUTRIENT_META[k].label}</GText>
            </View>
          ))}
        </View>
      </Panel>
    );
  };

  const renderItem = (item: PlateItem) => {
    const food = FOODS[item.foodId];
    if (!food) return null;
    const n = nutrientsFor(food, item.servings);
    const on = selected === item.key;
    const unsure = item.confidence != null && item.confidence < 0.5;
    return (
      <Pressable
        key={item.key}
        onPress={() => item.detections.length && setSelected(on ? null : item.key)}
        style={[styles.itemCard, { backgroundColor: c.surface, borderColor: on ? c.accentFrom : c.edge }]}
      >
        <View style={styles.inlineRow}>
          <View style={{ flex: 1, minWidth: 0 }}>
            <GText variant="bodyStrong" numberOfLines={1}>{food.name}</GText>
            <GText variant="caption" tone="muted" numberOfLines={1}>
              {item.confidence == null ? 'Added by hand' : `${Math.round(item.confidence * 100)}% sure${unsure ? ', please check' : ''}`}
              {'  ·  '}
              {quantityLabel(food, item.servings)}
            </GText>
          </View>
          <GText variant="title" size={18}>{formatNutrient('calories', n.calories)}</GText>
          <GText variant="caption" tone="muted" style={{ marginLeft: 3 }}>kcal</GText>
        </View>

        <View style={[styles.inlineRow, { marginTop: 8 }]}>
          <View style={[styles.stepper, { borderColor: c.edge, backgroundColor: c.surfaceHi }]}>
            <Pressable onPress={() => changeServings(item.key, -1)} hitSlop={6} style={styles.stepBtn} accessibilityLabel={`Less ${food.name}`}>
              <Minus size={16} color={c.text} />
            </Pressable>
            <GText variant="label" style={{ minWidth: 70, textAlign: 'center' }}>{portionLabel(food, item.servings)}</GText>
            <Pressable onPress={() => changeServings(item.key, 1)} hitSlop={6} style={styles.stepBtn} accessibilityLabel={`More ${food.name}`}>
              <Plus size={16} color={c.text} />
            </Pressable>
          </View>
          <GText variant="caption" tone="muted" style={{ flex: 1, marginLeft: 10 }} numberOfLines={1}>
            P {formatNutrient('protein', n.protein)}g · C {formatNutrient('carbohydrates', n.carbohydrates)}g · F {formatNutrient('total_fat', n.total_fat)}g
          </GText>
          <Pressable onPress={() => removeItem(item.key)} hitSlop={8} accessibilityLabel={`Remove ${food.name}`}>
            <Trash2 size={18} color={c.textMuted} />
          </Pressable>
        </View>

        {item.alts.length > 0 && (
          <View style={[styles.altRow]}>
            <GText variant="caption" tone="muted">Not right?</GText>
            {item.alts.map((id) => (
              <Pressable key={id} onPress={() => swapFood(item.key, id)} style={[styles.altChip, { borderColor: c.edge }]} accessibilityRole="button">
                <GText variant="label" size={11}>{FOODS[id]?.name}</GText>
              </Pressable>
            ))}
          </View>
        )}
      </Pressable>
    );
  };

  const renderSaveBar = () => (
    <Panel tone="raised" radius={16} padding={12} style={{ gap: 10 }}>
      <View style={styles.mealChips}>
        {MEAL_TYPES.map((m) => {
          const on = m === mealType;
          return (
            <Pressable
              key={m}
              onPress={() => {
                juice.play('toggle');
                setMealType(m);
                setSavedPlate(null);
              }}
              accessibilityRole="button"
              accessibilityState={{ selected: on }}
              style={[styles.mealChip, { borderColor: on ? c.accentFrom : c.edge, backgroundColor: on ? c.surfaceHi : 'transparent' }]}
            >
              <GText variant="label" tone={on ? 'accent' : 'text'}>{MEAL_LABELS[m]}</GText>
            </Pressable>
          );
        })}
      </View>
      {isSaved ? (
        <View style={[styles.inlineRow, { justifyContent: 'center', minHeight: 44 }]}>
          <Check size={18} color={c.success} />
          <GText variant="bodyStrong" style={{ color: c.success }}>Saved to today’s {MEAL_LABELS[mealType].toLowerCase()}</GText>
        </View>
      ) : (
        <GameButton label={saving ? 'Saving…' : `Save as ${MEAL_LABELS[mealType].toLowerCase()}`} icon={Save} size="md" onPress={onSave} />
      )}
    </Panel>
  );

  const renderToday = () => {
    const eaten = mealTotals(meals);
    return (
      <Panel tone="raised" radius={16} padding={14} style={{ gap: 8 }}>
        <View style={styles.inlineRow}>
          <GText variant="title" size={18} style={{ flex: 1 }}>Today</GText>
          <GText variant="bodyStrong" tone="accent">{formatNutrient('calories', eaten.calories)} kcal eaten</GText>
          {burnedToday > 0 && (
            <GText variant="caption" tone="muted">· {formatNutrient('calories', burnedToday)} burned</GText>
          )}
        </View>
        {meals.length > 0 && (
          <GText variant="caption" tone="muted">
            Protein {formatNutrient('protein', eaten.protein)} g · Carbs {formatNutrient('carbohydrates', eaten.carbohydrates)} g · Fat{' '}
            {formatNutrient('total_fat', eaten.total_fat)} g
          </GText>
        )}
        {mealsError && <GText variant="caption" tone="lossInk">{mealsError}</GText>}
        {!mealsError && meals.length === 0 && <GText variant="caption" tone="muted">Nothing logged yet today. Scan a plate and save it.</GText>}
        {meals.map((m) => (
          <View key={m.id} style={[styles.mealRow, { borderColor: c.edge }]}>
            <View style={{ flex: 1, minWidth: 0 }}>
              <GText variant="bodyStrong" numberOfLines={1}>
                {MEAL_LABELS[m.meal]}
                <GText variant="caption" tone="muted">  {new Date(m.created_at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}</GText>
              </GText>
              <GText variant="caption" tone="muted" numberOfLines={1}>{m.items.map((i) => i.name).join(', ')}</GText>
            </View>
            <GText variant="bodyStrong">{formatNutrient('calories', m.calories)} kcal</GText>
            <Pressable onPress={() => onDeleteMeal(m)} hitSlop={8} accessibilityLabel={`Delete ${MEAL_LABELS[m.meal]}`}>
              <Trash2 size={16} color={c.textMuted} />
            </Pressable>
          </View>
        ))}
      </Panel>
    );
  };

  const renderResult = () => (
    <View style={{ gap: 12 }}>
      {phase === 'result' && items.length === 0 && (
        <Panel tone="raised" radius={16} padding={14}>
          <GText variant="bodyStrong">No food found</GText>
          <GText variant="caption" tone="muted">
            Try again from above in good light, or add the food by hand. The scanner knows 98 everyday Indian foods and drinks.
          </GText>
        </Panel>
      )}
      {items.length > 0 && renderTotals()}
      {items.map(renderItem)}
      {items.length > 0 && renderSaveBar()}
      <View style={styles.actionsRow}>
        <GameButton label="Add food" icon={Search} size="md" variant="secondary" onPress={openSearch} />
        <GameButton label="Scan again" icon={Camera} size="md" onPress={() => pickPhoto('camera')} />
      </View>
      <Pressable onPress={() => pickPhoto('library')} hitSlop={8} style={{ alignSelf: 'center' }}>
        <GText variant="bodyStrong" tone="accent">Choose another photo</GText>
      </Pressable>
      <GText variant="caption" tone="dim" style={{ textAlign: 'center' }}>
        Estimates use usual Indian home portions. Adjust the amounts to match your plate.
      </GText>
      {renderToday()}
    </View>
  );

  const results = useMemo(() => searchFoods(FOODS, query), [query]);

  const renderSearch = () => (
    <View style={[StyleSheet.absoluteFill, { backgroundColor: c.bg, paddingTop: insets.top + 8, paddingHorizontal: 16, paddingBottom: insets.bottom }]}>
      <View style={styles.header}>
        <Pressable onPress={() => setSearchOpen(false)} hitSlop={10} accessibilityLabel="Back">
          <ArrowLeft size={22} color={c.text} />
        </Pressable>
        <View style={[styles.searchBox, { backgroundColor: c.surface, borderColor: c.edge }]}>
          <Search size={16} color={c.textMuted} />
          <TextInput
            value={query}
            onChangeText={setQuery}
            placeholder="Search 98 foods"
            placeholderTextColor={c.textDim}
            autoFocus
            style={[styles.searchInput, { color: c.text }]}
            returnKeyType="search"
          />
        </View>
      </View>
      <FlatList
        data={results}
        keyExtractor={(f) => String(f.id)}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{ paddingVertical: 8, gap: 6 }}
        renderItem={({ item: food }) => (
          <Pressable onPress={() => addFood(food)} style={[styles.searchRow, { backgroundColor: c.surface, borderColor: c.edge }]}>
            <View style={{ flex: 1, minWidth: 0 }}>
              <GText variant="bodyStrong" numberOfLines={1}>{food.name}</GText>
              <GText variant="caption" tone="muted" numberOfLines={1}>
                {portionLabel(food, 1)} {quantityLabel(food, 1)} · {formatNutrient('calories', nutrientsFor(food, 1).calories)} kcal
              </GText>
            </View>
            <Plus size={18} color={c.accent} />
          </Pressable>
        )}
        ListEmptyComponent={<GText variant="body" tone="muted" style={{ textAlign: 'center', marginTop: 24 }}>No food by that name.</GText>}
      />
    </View>
  );

  const unsupported = Platform.OS === 'web';

  return (
    <Modal visible={visible} animationType="slide" supportedOrientations={['landscape', 'portrait']} onRequestClose={searchOpen ? () => setSearchOpen(false) : onClose}>
      <View style={[styles.root, { backgroundColor: c.bg, paddingTop: insets.top + 8, paddingLeft: insets.left + 16, paddingRight: insets.right + 16 }]}>
        <View style={styles.header}>
          <Utensils size={20} color={c.accent} />
          <GText variant="title" style={{ flex: 1, marginLeft: 8 }}>Food scan</GText>
          <Pressable onPress={onClose} hitSlop={10} accessibilityLabel="Close">
            <X size={22} color={c.text} />
          </Pressable>
        </View>

        {unsupported ? (
          <Panel tone="raised" radius={16} padding={16}>
            <GText variant="body">The food scan runs on the phone app.</GText>
          </Panel>
        ) : wide && image ? (
          <View style={{ flex: 1, flexDirection: 'row', gap: 16 }}>
            <View style={{ width: photoMaxW, alignItems: 'center' }}>{renderPhoto()}</View>
            <ScrollView style={{ flex: 1 }} contentContainerStyle={{ paddingBottom: insets.bottom + 24 }}>{renderResult()}</ScrollView>
          </View>
        ) : (
          <ScrollView contentContainerStyle={{ gap: 12, paddingBottom: insets.bottom + 24 }}>
            {image ? (
              <View style={{ alignItems: 'center' }}>{renderPhoto()}</View>
            ) : phase === 'pick' && items.length === 0 ? (
              <>
                {renderPick()}
                {renderToday()}
              </>
            ) : null}
            {(phase !== 'pick' || items.length > 0) && renderResult()}
          </ScrollView>
        )}

        {/* The detector: a hidden WebView running onnxruntime-web on the app's bundled model. */}
        {visible && !unsupported && (
          <View style={styles.hiddenWeb} pointerEvents="none">
            <WebView
              key={webKey}
              ref={webRef}
              source={{ html: FOOD_SCANNER_HTML, baseUrl: 'http://127.0.0.1:8888' }}
              originWhitelist={['*']}
              javaScriptEnabled
              domStorageEnabled
              mixedContentMode="always"
              onMessage={onMessage}
              onLoadEnd={() => {
                pageLoaded.current = true;
                const job = pending.current;
                pending.current = null;
                if (job && job.id === activeId.current) inject(job.id, job.dataUrl);
              }}
              onError={() => setModel('failed')}
            />
          </View>
        )}

        {searchOpen && renderSearch()}
      </View>
    </Modal>
  );
};

const styles = StyleSheet.create({
  root: { flex: 1 },
  header: { flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 12, minHeight: 36 },
  inlineRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  bigIcon: { width: 72, height: 72, borderRadius: 36, borderWidth: 1, alignItems: 'center', justifyContent: 'center' },
  pickButtons: { gap: 10, alignItems: 'center', marginTop: 4 },
  photo: { borderRadius: 16, overflow: 'hidden', borderWidth: 1, backgroundColor: '#000' },
  photoBusy: { backgroundColor: 'rgba(0,0,0,0.45)', alignItems: 'center', justifyContent: 'center' },
  box: { position: 'absolute', borderRadius: 6 },
  boxTag: { position: 'absolute', left: -2, top: -2, maxWidth: 160, paddingHorizontal: 6, paddingVertical: 2, borderTopLeftRadius: 6, borderBottomRightRadius: 6 },
  nutrientGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  nutrientCell: { flexGrow: 1, flexBasis: '30%', borderWidth: 1, borderRadius: 12, paddingVertical: 8, paddingHorizontal: 10 },
  itemCard: { borderWidth: 1.5, borderRadius: 16, padding: 12 },
  stepper: { flexDirection: 'row', alignItems: 'center', borderWidth: 1, borderRadius: 12, paddingHorizontal: 4, height: 34 },
  stepBtn: { width: 28, height: 28, alignItems: 'center', justifyContent: 'center' },
  altRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6, marginTop: 8 },
  altChip: { borderWidth: 1, borderRadius: 999, paddingHorizontal: 10, paddingVertical: 4 },
  mealChips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  mealChip: { flexGrow: 1, alignItems: 'center', borderWidth: 1.5, borderRadius: 999, paddingHorizontal: 12, paddingVertical: 7 },
  mealRow: { flexDirection: 'row', alignItems: 'center', gap: 10, borderTopWidth: 1, paddingTop: 8 },
  actionsRow: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', gap: 10, marginTop: 4 },
  searchBox: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 8, borderWidth: 1, borderRadius: 12, paddingHorizontal: 12, height: 42 },
  searchInput: { flex: 1, fontSize: 15, paddingVertical: 0 },
  searchRow: { flexDirection: 'row', alignItems: 'center', gap: 10, borderWidth: 1, borderRadius: 12, paddingHorizontal: 12, paddingVertical: 10 },
  hiddenWeb: { position: 'absolute', width: 1, height: 1, opacity: 0, left: 0, bottom: 0, overflow: 'hidden' },
});
