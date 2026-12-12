import * as THREE from 'three';
import type { ShadowCone, ShadowSettings } from './occlusion-pass';
import { roomCones, roomLights, sameStudio, shadowShares, type Studio } from './ceramic';
import {
  BACK_LIMIT, BALL_LIMIT, DEFAULT_FILL, DEFAULT_LIGHT, DEFAULT_RIM, LIGHT_SIZE_MAX, MATCAP_SCALE, STUDIO_SIZE_MAX, ballDirection, ballPoint,
  ALL_ROUND, describeRoomLights, directionToBall, moveOnBall, parseLight, pinnedOnBall, studioOf, viewRestLeft, worldLight,
  type LightSettings, type MatcapTransform, type StudioLightSettings,
} from './light';
import { ENVIRONMENTS, type Environments } from './environments';

const STORAGE_KEY = 'esper-light-v1';
type Which = 'key' | 'fill' | 'rim';
const LIGHTS: Which[] = ['key', 'fill', 'rim'];
const NAMES: Record<Which, string> = { key: 'Key', fill: 'Fill', rim: 'Rim' };
const COLORS: Record<Which, string> = { key: '#ffd166', fill: '#9ecbff', rim: '#f4f4f4' };

/** A warmth (-1 to 1) as a colour temperature, rounded to 100 K. */
export function kelvin(warmth: number): number { return Math.round(6500 * 2 ** (-0.9 * warmth) / 100) * 100; }

/**
 * Light & environment: the studio ball and its settings. The ball shows a
 * glazed surface lit by the studio (the selected model's ceramic, if it has
 * one), with its three lights on it: the key (the shadows' light, and the
 * one that turns the matcaps), a fill and a rim. Drag a light to move it;
 * on the ring around the ball a light is behind the work, round to straight
 * behind at the ring's edge (a rim light). Its brightness, warmth and size
 * are below; the key's size is its shadows' softness too. The environment
 * (a panorama, or the simple studio's sky and floor) lights and is
 * reflected by ceramic surfaces; it follows the camera, as the lights do.
 * Its own lights (a window, a softbox, a sky: found in it) are said in
 * words, marked on the ball with diamonds, and cast shadows as the key
 * does unless unticked.
 * Scroll on the ball to scale the matcaps; double-click to put the chosen
 * light back. The settings persist on this computer. Light off, there are no
 * shadows, the matcaps show as drawn and ceramics take the simple studio.
 */
export function createLightControls(options: {
  /** The matcaps the light turns (shared by every material that shows them). */
  transform: MatcapTransform;
  /** The greyball: the matcap whose key light the shadows come from. */
  greyball: THREE.CanvasTexture;
  camera: () => THREE.Camera;
  environments: Environments;
  /** The ball's picture, `size` pixels across, lit by `studio`. */
  preview: (studio: Studio, size: number) => Uint8ClampedArray;
  /** The studio changed (`quick` while a light or slider moves: settle
   * later); `matcaps`: whether it lights the matcaps too (an environment's, when ticked). */
  onStudio: (studio: Studio, quick: boolean, matcaps: boolean, turning?: boolean) => void;
  /** The matcaps something shows now: the ones turned while a light moves (all of them, when left out). */
  shown?: () => Set<THREE.Texture>;
  /** Asks for a frame. */
  onChange: () => void;
}) {
  const $ = <T extends Element>(selector: string) => document.querySelector<T>(selector)!;
  const ball = $<HTMLCanvasElement>('#light-ball'), power = $<HTMLButtonElement>('#light-toggle'), toggle = $<HTMLButtonElement>('#shadow-toggle');
  const strength = $<HTMLInputElement>('#shadow-strength'), strengthValue = $<HTMLOutputElement>('#shadow-strength-value'), pin = $<HTMLInputElement>('#light-pin');
  const chips = Array.from(document.querySelectorAll<HTMLButtonElement>('[data-studio-light]'));
  const lightOn = $<HTMLInputElement>('#studio-light-on');
  const intensity = $<HTMLInputElement>('#light-intensity'), intensityValue = $<HTMLOutputElement>('#light-intensity-value');
  const warmth = $<HTMLInputElement>('#light-warmth'), warmthValue = $<HTMLOutputElement>('#light-warmth-value');
  const size = $<HTMLInputElement>('#light-size'), sizeValue = $<HTMLOutputElement>('#light-size-value');
  const environment = $<HTMLSelectElement>('#environment'), loadButton = $<HTMLButtonElement>('#environment-load'), file = $<HTMLInputElement>('#environment-file');
  const envStrength = $<HTMLInputElement>('#environment-strength'), envStrengthValue = $<HTMLOutputElement>('#environment-strength-value');
  const envTurn = $<HTMLInputElement>('#environment-turn'), envTurnValue = $<HTMLOutputElement>('#environment-turn-value');
  const envStatus = $<HTMLElement>('#environment-status'), envLights = $<HTMLElement>('#environment-lights'), roomShadows = $<HTMLInputElement>('#room-shadows'), roomShadowsRow = $<HTMLElement>('#room-shadows-row');
  const matcapsInRoom = $<HTMLInputElement>('#matcaps-in-room'), matcapsInRoomRow = $<HTMLElement>('#matcaps-in-room-row'), hint = $<HTMLElement>('#light-hint');
  const envFixed = $<HTMLInputElement>('#environment-fixed');
  const ballLabel = ball.getAttribute('aria-label') ?? '', ballTitle = ball.title;
  let stored: string | null = null;
  try { stored = localStorage.getItem(STORAGE_KEY); } catch { /* Defaults. */ }
  let settings: LightSettings = parseLight(stored), chosen: Which = 'key';
  const transform = options.transform;
  const key = transform.keyLight(options.greyball);
  // The studio as the settings make it now (an environment that stays put in the world: from where the view stands in it).
  const studioNow = () => studioOf(settings, key, options.environments.get(settings.environment), options.camera());
  let saving = 0, applying = 0, applyQuick = true, drawn = '', studio = studioNow();
  // Whether the view's turning has lit the surfaces quickly, with the picture in full still to come once it rests.
  let viewTurned = false;
  // When the view last turned (the page's clock), and the frame asked for once it will have rested since.
  let viewTurnedAt = 0, viewRest = 0;
  // A light or a slider is being moved (quick updates, not yet settled): the shadows are drawn lightly meanwhile.
  let moving = false;
  // Whether the page has been told of the studio (and whether it lit the matcaps then), and whether what it
  // was last told to draw was a quick picture.
  let told = false, toldLit = false, unsettled = false;
  // How the studio's light divides among what casts shadows (ceramic.ts
  // shadowShares: the key, and the room's lights): a small texture, drawn
  // again with the studio, and a count that the shadows' cache follows.
  const SHARES_SIDE = 32, sharesTexture = new THREE.DataTexture(new Uint16Array(SHARES_SIDE * SHARES_SIDE * 4), SHARES_SIDE, SHARES_SIDE, THREE.RGBAFormat, THREE.HalfFloatType);
  sharesTexture.minFilter = sharesTexture.magFilter = THREE.LinearFilter;
  let sharesVersion = 0, divided: Studio | null = null, dividedRoom = false;
  // The room's lights' discs as the view sees them (roomCones), while they cast shadows.
  let discs: ReturnType<typeof roomCones> = [];
  function divide(next: Studio, room: boolean) {
    if (next === divided && room === dividedRoom) return;
    divided = next; dividedRoom = room; discs = room ? roomCones(next) : [];
    const shares = shadowShares(next, room, SHARES_SIDE), data = sharesTexture.image.data as Uint16Array;
    let changed = false;
    for (let i = 0; i < shares.length; i++) {
      const half = THREE.DataUtils.toHalfFloat(shares[i]);
      if (data[i] !== half) { data[i] = half; changed = true; }
    }
    // (Moving the key alone leaves it as it was: the shadows' cache stands.)
    if (changed || !sharesVersion) { sharesTexture.needsUpdate = true; sharesVersion++; }
  }
  divide(studio, settings.roomShadows);
  // The ball's picture as last baked (drawn under the lights).
  const picture = document.createElement('canvas');

  for (const choice of ENVIRONMENTS) environment.append(new Option(choice.name, choice.id));
  const custom = new Option('Your image', 'custom');
  environment.append(custom);

  const save = () => {
    clearTimeout(saving);
    saving = window.setTimeout(() => { try { localStorage.setItem(STORAGE_KEY, JSON.stringify(settings)); } catch { /* This session only. */ } }, 200);
  };
  // The matcaps and the ceramics are drawn again at most once a frame, while
  // a light or a slider moves (quick), and in full once it settles.
  const apply = (quick: boolean) => {
    applyQuick &&= quick;
    if (applying) return;
    applying = requestAnimationFrame(() => {
      applying = 0;
      const settle = !applyQuick;
      applyQuick = true;
      // (Let go: a frame for the shadows in full.)
      if (moving !== !settle) { moving = !settle; options.onChange(); }
      // (While it moves, only the matcaps something shows are turned; the rest once it settles.)
      const only = settle ? undefined : options.shown?.();
      if (settings.on ? transform.set(settings.rotation, settings.scale, only) : transform.set(DEFAULT_LIGHT.rotation, DEFAULT_LIGHT.scale, only)) options.onChange();
      // The studio is told of when it lights anything differently (or a quick
      // picture is still to be drawn in full): a slider that changes none of
      // its lights (the shadows' strength, a switch) bakes nothing again.
      const next = studioNow(), lit = !!next.environment && settings.matcapsInRoom;
      const same = told && lit === toldLit && sameStudio(next, studio);
      if (!same) studio = next;
      // (What casts shadows has changed after the frame that this change asked for was drawn: another.)
      // (The count follows the discs too: they never change without the light dividing anew.)
      const version = sharesVersion;
      divide(studio, settings.roomShadows);
      if (sharesVersion !== version) options.onChange();
      if (!same || (settle && unsettled)) {
        told = true; toldLit = lit; unsettled = !settle;
        if (settle) viewTurned = false;
        options.onStudio(studio, !settle, lit);
        bake(!settle);
      }
      draw();
    });
  };
  /** Whether the studio lights the matcaps too: an environment's, when ticked (they are then baked, not turned or scaled). */
  const litMatcaps = () => !!studio.environment && settings.matcapsInRoom;
  const update = (next: LightSettings, quick = false) => { settings = next; save(); sync(); apply(quick); options.onChange(); };
  // A change that comes in a run (the wheel, a held arrow key) is drawn quickly, and in full a moment after the last.
  let settling = 0;
  const settleSoon = () => { clearTimeout(settling); settling = window.setTimeout(() => { settling = 0; apply(false); }, 150); };
  const studioLight = (which: Which): StudioLightSettings | null => which === 'fill' ? settings.fill : which === 'rim' ? settings.rim : null;
  const withLight = (which: Which, change: Partial<StudioLightSettings>): LightSettings =>
    which === 'fill' ? { ...settings, fill: { ...settings.fill, ...change } } : { ...settings, rim: { ...settings.rim, ...change } };

  // The ball's geometry in the canvas: the ring around it reaches the canvas's edge.
  const metrics = () => {
    const ratio = Math.max(1, Math.min(3, window.devicePixelRatio || 1)), css = ball.clientWidth || 160, side = Math.round(css * ratio);
    return { ratio, side, centre: side / 2, radius: side / 2 / BACK_LIMIT - ratio };
  };
  // Where a light shows (ball units: within 1 in front, out to BACK_LIMIT behind).
  const place = (which: Which) => {
    if (which === 'key') {
      if (settings.pinned && settings.world) return pinnedOnBall(new THREE.Vector3().fromArray(settings.world), options.camera());
      return { ...ballPoint(settings, key), front: true };
    }
    const light = studioLight(which)!;
    return { x: light.x, y: light.y, front: Math.hypot(light.x, light.y) <= 1 };
  };
  /** Bakes the ball's picture with the studio (small while something moves). */
  function bake(quick: boolean) {
    if (!ball.isConnected || !ball.offsetParent) return;
    const { radius } = metrics(), pixels = quick ? 96 : Math.min(256, Math.max(64, Math.round(radius * 2)));
    if (picture.width !== pixels) { picture.width = pixels; picture.height = pixels; }
    const context = picture.getContext('2d');
    if (!context) return;
    const image = context.createImageData(pixels, pixels);
    image.data.set(options.preview(studio, pixels));
    context.putImageData(image, 0, 0);
  }
  function draw() {
    const { ratio, side, centre, radius } = metrics();
    if (ball.width !== side) { ball.width = side; ball.height = side; }
    const context = ball.getContext('2d');
    if (!context) return;
    drawn = LIGHTS.map(which => { const p = place(which); return `${p.x.toFixed(3)} ${p.y.toFixed(3)} ${p.front}`; }).join('|');
    context.clearRect(0, 0, side, side);
    // The ring around the ball: behind the work.
    context.beginPath(); context.arc(centre, centre, radius * BACK_LIMIT - ratio, 0, Math.PI * 2);
    context.fillStyle = 'rgba(255, 255, 255, 0.05)'; context.fill();
    context.lineWidth = ratio; context.strokeStyle = 'rgba(255, 255, 255, 0.14)'; context.stroke();
    context.save();
    context.beginPath(); context.arc(centre, centre, radius, 0, Math.PI * 2); context.clip();
    if (picture.width) context.drawImage(picture, centre - radius, centre - radius, radius * 2, radius * 2);
    else { context.fillStyle = '#555'; context.fillRect(0, 0, side, side); }
    context.restore();
    // The lights: filled in front, hollow behind; the chosen one ringed; one off, faint.
    for (const which of LIGHTS) {
      const p = place(which), light = studioLight(which), off = !settings.on || (light ? !light.on : false);
      const x = centre + p.x * radius, y = centre - p.y * radius, r = 5.5 * ratio;
      context.globalAlpha = off ? 0.35 : 1;
      context.lineWidth = 2 * ratio;
      context.beginPath(); context.arc(x, y, r, 0, Math.PI * 2);
      context.fillStyle = p.front ? COLORS[which] : 'rgba(0, 0, 0, 0.35)';
      context.strokeStyle = p.front ? 'rgba(20, 20, 20, 0.85)' : COLORS[which];
      context.fill(); context.stroke();
      if (which === chosen) {
        context.beginPath(); context.arc(x, y, r + 3.5 * ratio, 0, Math.PI * 2);
        context.lineWidth = 1.5 * ratio; context.strokeStyle = COLORS[which]; context.stroke();
      }
      context.globalAlpha = 1;
    }
    // The environment's own lights: a small open diamond each, in its
    // colour, where it shows in the view (dashed behind). Marks, not
    // handles: drawn over the dots, so one beside a studio light still shows.
    for (const { direction, light } of settings.on ? roomLights(studio) : []) {
      // (One from all round has no place to mark.)
      if (light.radius * 180 / Math.PI >= ALL_ROUND) continue;
      const p = directionToBall(direction), front = Math.hypot(p.x, p.y) <= 1, x = centre + p.x * radius, y = centre - p.y * radius, r = 3.5 * ratio;
      const peak = Math.max(light.color[0], light.color[1], light.color[2], 1e-9), tint = `rgb(${light.color.map(c => Math.round(255 * (c / peak) ** (1 / 2.2))).join(' ')})`;
      context.beginPath(); context.moveTo(x, y - r); context.lineTo(x + r, y); context.lineTo(x, y + r); context.lineTo(x - r, y); context.closePath();
      context.setLineDash(front ? [] : [2 * ratio, 1.5 * ratio]);
      context.lineWidth = 3 * ratio; context.strokeStyle = 'rgba(20, 20, 20, 0.85)'; context.stroke();
      context.lineWidth = 1.25 * ratio; context.strokeStyle = tint; context.stroke();
      context.setLineDash([]);
    }
  }
  function sync() {
    const enabled = settings.on, light = studioLight(chosen);
    power.setAttribute('aria-pressed', String(settings.on));
    power.textContent = `Light: ${settings.on ? 'on' : 'off'}`;
    toggle.setAttribute('aria-pressed', String(settings.shadow));
    toggle.textContent = `Shadows: ${settings.shadow ? 'on' : 'off'}`;
    strength.value = String(Math.round(settings.strength * 100)); strengthValue.value = `${Math.round(settings.strength * 100)}%`;
    toggle.disabled = pin.disabled = !enabled;
    strength.disabled = !enabled || !settings.shadow;
    pin.checked = settings.pinned;
    for (const chip of chips) {
      const which = chip.dataset.studioLight as Which;
      chip.setAttribute('aria-checked', String(which === chosen)); chip.disabled = !enabled;
      chip.classList.toggle('off', which !== 'key' && !studioLight(which)!.on);
    }
    // The chosen light's own settings.
    lightOn.checked = light ? light.on : true;
    lightOn.disabled = !enabled || !light;
    lightOn.title = light ? `${NAMES[chosen]} light on or off` : 'The key light is always on: turn the whole light off above';
    const level = light ? light.intensity : settings.keyIntensity, warm = light ? light.warmth : settings.keyWarmth;
    intensity.value = String(Math.round(level * 100)); intensityValue.value = `${Math.round(level * 100)}%`;
    warmth.value = String(Math.round(warm * 100)); warmthValue.value = `${kelvin(warm)} K`;
    size.max = String(light ? STUDIO_SIZE_MAX : LIGHT_SIZE_MAX);
    const diameter = light ? light.size : settings.size;
    size.value = String(diameter); sizeValue.value = `${Number(diameter.toFixed(1))}°`;
    size.title = light ? 'The light\'s size: larger gives broader, softer highlights' : 'The key\'s size: larger casts softer shadows and broader highlights';
    for (const input of [intensity, warmth, size]) input.disabled = !enabled || (light ? !light.on : false);
    // The environment.
    custom.hidden = !options.environments.customName; custom.text = `Your image: ${options.environments.customName ?? ''}`;
    // (One not offered, your image gone or an id from elsewhere, is lit as the simple studio: so shown.)
    const offered = settings.environment === 'custom' ? !!options.environments.customName : ENVIRONMENTS.some(choice => choice.id === settings.environment);
    environment.value = offered ? settings.environment : 'simple';
    environment.title = ENVIRONMENTS.find(choice => choice.id === environment.value)?.title ?? 'An image of your own';
    envStrength.value = String(Math.round(settings.environmentStrength * 100)); envStrengthValue.value = `${Math.round(settings.environmentStrength * 100)}%`;
    envTurn.value = String(Math.round(settings.environmentTurn)); envTurnValue.value = `${Math.round(settings.environmentTurn)}°`;
    envFixed.checked = settings.environmentFixed;
    for (const input of [environment, envStrength, envTurn, envFixed]) input.disabled = !enabled;
    loadButton.disabled = !enabled;
    const status = options.environments.status(settings.environment);
    envStatus.textContent = status.error ?? (status.loading ? 'Reading the environment…' : status.note ?? '');
    // What lights the environment has of its own, in words, and whether they
    // cast shadows: neither shown in the simple studio, which has none.
    const room = enabled ? options.environments.get(settings.environment) : null;
    const found = room ? roomLights({ lights: [], environment: room, strength: 1, turn: settings.environmentTurn * Math.PI / 180 }) : [];
    envLights.hidden = !room; envLights.textContent = room ? describeRoomLights(found, settings.environmentStrength, room.clipped) : '';
    roomShadowsRow.hidden = !room || !found.length;
    roomShadows.checked = settings.roomShadows; roomShadows.disabled = !settings.shadow || !(settings.environmentStrength > 0);
    // Whether it lights the matcaps too; and what the sheet's last line and the ball then say (a bake is not scaled).
    matcapsInRoomRow.hidden = !room; matcapsInRoom.checked = settings.matcapsInRoom;
    const baked = !!room && settings.matcapsInRoom;
    // (An environment that stays put in the world: the three lights still follow the camera, the key unless pinned.)
    const follow = settings.environmentFixed ? 'The environment stays put as the view turns; the lights follow the camera.' : 'They follow the camera.';
    hint.textContent = baked
      ? `The environment and the three lights light every surface, ceramics and matcaps alike. ${follow}`
      : `The lights and environment light ceramic surfaces (Clay & glaze). ${follow} Matcaps turn with the key.`;
    const unscaled = (text: string) => baked ? text.replace('; scroll to scale the matcaps', '').replace(' · Scroll to scale the matcaps', '') : text;
    ball.setAttribute('aria-label', unscaled(ballLabel)); ball.title = unscaled(ballTitle);
    ball.classList.toggle('off', !enabled); ball.setAttribute('aria-disabled', String(!enabled)); ball.tabIndex = enabled ? 0 : -1;
    const p = place(chosen);
    ball.setAttribute('aria-valuetext', `${NAMES[chosen]} light ${p.front ? 'in front' : 'behind'}, ${Math.round(Math.atan2(p.y, p.x) * 180 / Math.PI)}° round${settings.pinned && chosen === 'key' ? ', pinned to the world' : ''}${baked ? '' : `; matcaps at ${Math.round(settings.scale * 100)}%`}`);
    draw();
  }

  // On the ball, in its units (x right, y up), unclamped.
  const onBall = (event: PointerEvent | MouseEvent) => {
    const box = ball.getBoundingClientRect(), half = box.width / 2, radius = half / BACK_LIMIT;
    return { x: (event.clientX - box.left - half) / radius, y: (half - (event.clientY - box.top)) / radius };
  };
  const moveTo = (which: Which, { x, y }: { x: number; y: number }, quick: boolean) => {
    const r = Math.hypot(x, y);
    if (which === 'key') {
      // The key is in front, within the rim.
      if (r > BALL_LIMIT) { x *= BALL_LIMIT / r; y *= BALL_LIMIT / r; }
      const next = moveOnBall(settings, key, x, y);
      if (next.pinned) next.world = ballDirection({ x, y }).transformDirection(options.camera().matrixWorld).toArray() as [number, number, number];
      update(next, quick);
    } else {
      if (r > BACK_LIMIT) { x *= BACK_LIMIT / r; y *= BACK_LIMIT / r; }
      update(withLight(which, { x, y }), quick);
    }
  };
  const choose = (which: Which) => { if (chosen !== which) { chosen = which; sync(); } };
  // (The light dragged, and the pointer that drags it: another, a pen hovering or a second finger, neither steers it nor ends the drag.)
  let dragging: Which | null = null, draggedBy = -1;
  ball.addEventListener('pointerdown', event => {
    if (event.button !== 0 || !settings.on) return;
    if (dragging && event.pointerId !== draggedBy && ball.hasPointerCapture(draggedBy)) return;
    const at = onBall(event), { ratio, radius } = metrics(), reach = 14 * ratio / radius;
    // The light under the pointer, else the chosen one comes to it.
    let nearest: Which | null = null, best = reach;
    for (const which of LIGHTS) { const p = place(which), d = Math.hypot(p.x - at.x, p.y - at.y); if (d < best) { best = d; nearest = which; } }
    if (nearest) choose(nearest);
    // (A drag settles when it is let go: not in the middle, from a wheel turn just before it.)
    clearTimeout(settling); settling = 0;
    dragging = chosen; draggedBy = event.pointerId; ball.setPointerCapture(event.pointerId); ball.classList.add('dragging');
    moveTo(dragging, at, true); event.preventDefault();
  });
  ball.addEventListener('pointermove', event => { if (dragging && event.pointerId === draggedBy) moveTo(dragging, onBall(event), true); });
  const release = (event: PointerEvent) => {
    if (!dragging || event.pointerId !== draggedBy) return;
    dragging = null; ball.classList.remove('dragging');
    if (ball.hasPointerCapture(event.pointerId)) ball.releasePointerCapture(event.pointerId);
    apply(false);
  };
  ball.addEventListener('pointerup', release); ball.addEventListener('pointercancel', release);
  ball.addEventListener('wheel', event => {
    if (!settings.on) return;
    event.preventDefault();
    // (In an environment's light the matcaps are baked, as ceramics are: there is nothing to scale.)
    if (litMatcaps()) return;
    const scale = Math.min(MATCAP_SCALE[1], Math.max(MATCAP_SCALE[0], settings.scale * Math.exp(-event.deltaY * 0.0015)));
    if (scale !== settings.scale) { update({ ...settings, scale }, true); settleSoon(); }
  }, { passive: false });
  ball.addEventListener('dblclick', () => {
    if (!settings.on) return;
    if (chosen === 'key') {
      // (Pinned to the world, the shadows' light goes back with it: where the key now is, from this view.)
      const next: LightSettings = { ...settings, rotation: DEFAULT_LIGHT.rotation, scale: DEFAULT_LIGHT.scale, elevation: null };
      if (next.pinned) next.world = worldLight({ ...next, pinned: false }, key, options.camera()).toArray() as [number, number, number];
      update(next);
    }
    else { const back = chosen === 'fill' ? DEFAULT_FILL : DEFAULT_RIM; update(withLight(chosen, { x: back.x, y: back.y })); }
  });
  ball.addEventListener('keydown', event => {
    if (!settings.on) return;
    const p = place(chosen), turn = 5 * Math.PI / 180, radius = Math.hypot(p.x, p.y), angle = Math.atan2(p.y, p.x), limit = chosen === 'key' ? BALL_LIMIT : BACK_LIMIT;
    // (With Ctrl or Cmd held, minus and equals zoom the page: the browser's.
    // AltGr typing one arrives on Windows as Ctrl and Alt: that is the key itself.)
    const zoom = event.ctrlKey && !event.altKey || event.metaKey;
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      const next = angle + (event.key === 'ArrowLeft' ? turn : -turn);
      moveTo(chosen, { x: radius * Math.cos(next), y: radius * Math.sin(next) }, true); settleSoon();
    } else if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
      const next = Math.min(limit, Math.max(0, radius + (event.key === 'ArrowDown' ? 0.05 : -0.05)));
      moveTo(chosen, { x: next * Math.cos(angle), y: next * Math.sin(angle) }, true); settleSoon();
    } else if (!zoom && (event.key === '+' || event.key === '=' || event.key === '-')) {
      if (litMatcaps()) return;
      const scale = Math.min(MATCAP_SCALE[1], Math.max(MATCAP_SCALE[0], settings.scale * (event.key === '-' ? 1 / 1.1 : 1.1)));
      if (scale !== settings.scale) { update({ ...settings, scale }, true); settleSoon(); }
    } else return;
    event.preventDefault();
  });
  for (const chip of chips) chip.addEventListener('click', () => choose(chip.dataset.studioLight as Which));
  power.addEventListener('click', () => update({ ...settings, on: !settings.on }));
  toggle.addEventListener('click', () => update({ ...settings, shadow: !settings.shadow }));
  strength.addEventListener('input', () => update({ ...settings, strength: Number(strength.value) / 100 }));
  pin.addEventListener('change', () => {
    if (pin.checked) update({ ...settings, pinned: true, world: worldLight({ ...settings, pinned: false }, key, options.camera()).toArray() as [number, number, number] });
    else update({ ...settings, pinned: false });
  });
  envFixed.addEventListener('change', () => update({ ...settings, environmentFixed: envFixed.checked }));
  roomShadows.addEventListener('change', () => update({ ...settings, roomShadows: roomShadows.checked }));
  matcapsInRoom.addEventListener('change', () => update({ ...settings, matcapsInRoom: matcapsInRoom.checked }));
  lightOn.addEventListener('change', () => { if (chosen !== 'key') update(withLight(chosen, { on: lightOn.checked })); });
  // The chosen light's sliders: quick while they move, settled when let go.
  const slider = (input: HTMLInputElement, change: (value: number) => LightSettings) => {
    input.addEventListener('input', () => update(change(Number(input.value)), true));
    input.addEventListener('change', () => update(change(Number(input.value))));
  };
  slider(intensity, value => chosen === 'key' ? { ...settings, keyIntensity: value / 100 } : withLight(chosen, { intensity: value / 100 }));
  slider(warmth, value => chosen === 'key' ? { ...settings, keyWarmth: value / 100 } : withLight(chosen, { warmth: value / 100 }));
  slider(size, value => chosen === 'key' ? { ...settings, size: Math.min(LIGHT_SIZE_MAX, value) } : withLight(chosen, { size: value }));
  slider(envStrength, value => ({ ...settings, environmentStrength: value / 100 }));
  slider(envTurn, value => ({ ...settings, environmentTurn: value }));
  // (One that could not be read is tried again when chosen again.)
  environment.addEventListener('change', () => { options.environments.retry(environment.value); update({ ...settings, environment: environment.value }); });
  loadButton.addEventListener('click', () => file.click());
  file.addEventListener('change', () => {
    const chosenFile = file.files?.[0];
    file.value = '';
    if (!chosenFile) return;
    envStatus.textContent = `Reading ${chosenFile.name}…`;
    // (A frame first, so the words show before the work.)
    requestAnimationFrame(() => options.environments.load(chosenFile)
      .then(used => { if (used) update({ ...settings, environment: 'custom' }); })
      .catch((error: unknown) => { envStatus.textContent = error instanceof Error ? error.message : String(error); }));
  });
  // The ball is drawn again once its size is known (the sheet opens).
  new ResizeObserver(() => { bake(false); draw(); }).observe(ball);
  sync(); apply(false);

  // What casts shadows this frame: the key, then the room's lights' discs (theirs follow the view).
  const light = new THREE.Vector3(), casters: ShadowCone[] = [{ direction: light, radius: 0, light: 0, part: 1 }];
  const shadow: ShadowSettings = { cones: [], strength: 0, floor: true, floorY: 0, shares: sharesTexture, sharesVersion: 0 };
  return {
    get settings() { return settings; },
    /** What the ceramic surfaces are lit by now. */
    get studio() { return studio; },
    /** A count that changes when the light divides anew among what casts shadows (a render's key). */
    get shadowVersion() { return sharesVersion; },
    /** Whether a light or a slider is being moved (its shadows drawn lightly): a render starts over when it is let go. */
    get moving() { return moving; },
    /** Turns the light on or off (its settings kept). */
    setOn(on: boolean) { if (on !== settings.on) update({ ...settings, on }); },
    /** The greyball's key light on the ball. */
    get key() { return key; },
    /** An environment has been read: light with it if it is the one chosen. */
    environmentReady(id: string) { sync(); if (id === settings.environment) apply(false); },
    /** The ball's picture baked again (the selection's surface changed). */
    refresh() { if (ball.isConnected && ball.offsetParent) { bake(false); draw(); } },
    /** This frame's cast shadows (the light turned with the view unless pinned), or none. */
    shadow(camera: THREE.Camera, always = false): ShadowSettings | null {
      // (`always`: whether or not shadows are on, as a render's shadow pass draws them.)
      if (!always && (!settings.on || !settings.shadow || settings.strength <= 0)) return null;
      // (Light off, a render's shadow pass casts from the matcaps' own light, as they are drawn.)
      worldLight(settings.on ? settings : { ...settings, rotation: DEFAULT_LIGHT.rotation, scale: DEFAULT_LIGHT.scale, elevation: null, pinned: false }, key, camera, light);
      casters[0].radius = settings.size / 2 * Math.PI / 180;
      shadow.cones.length = 0; shadow.cones.push(casters[0]);
      for (let i = 0; i < discs.length; i++) {
        const disc = discs[i], caster = casters[1 + i] ??= { direction: new THREE.Vector3(), radius: 0, light: 0, part: 0 };
        caster.direction.set(disc.direction[0], disc.direction[1], disc.direction[2]).transformDirection(camera.matrixWorld);
        caster.radius = disc.radius; caster.light = 1 + disc.light; caster.part = disc.part; caster.samples = disc.samples;
        shadow.cones.push(caster);
      }
      shadow.strength = settings.strength; shadow.sharesVersion = sharesVersion; shadow.quick = moving;
      return shadow;
    },
    /**
     * The view as this frame draws it (`still`: at rest). An environment
     * that stays put in the world is seen from where the view now stands:
     * the surfaces are lit by it anew before the frame is drawn, quickly
     * while the view turns and in full once it rests. And a pinned light
     * moves on the ball as the view turns: drawn again where it now shows.
     */
    syncView(still = true) {
      const shown = ball.isConnected && !!ball.offsetParent;
      if (settings.on && settings.environmentFixed && !applying) {
        const next = studioNow(), lit = !!next.environment && settings.matcapsInRoom;
        if (!sameStudio(next, studio)) {
          studio = next; divide(studio, settings.roomShadows);
          told = true; toldLit = lit; unsettled = true; viewTurned = true; viewTurnedAt = performance.now();
          options.onStudio(studio, true, lit, true);
          if (shown) { bake(true); draw(); }
        } else if (viewTurned && still) {
          // (Only just stopped: a stroke may follow. A frame is asked for once the view will have rested.)
          const left = viewRestLeft(performance.now(), viewTurnedAt);
          if (left > 0) { if (!viewRest) viewRest = window.setTimeout(() => { viewRest = 0; options.onChange(); }, left + 4); }
          else {
            viewTurned = false; unsettled = false;
            options.onStudio(studio, false, lit);
            if (shown) { bake(false); draw(); }
          }
        }
      }
      if (!settings.pinned || !shown) return;
      const now = LIGHTS.map(which => { const p = place(which); return `${p.x.toFixed(3)} ${p.y.toFixed(3)} ${p.front}`; }).join('|');
      if (now !== drawn) draw();
    },
  };
}
