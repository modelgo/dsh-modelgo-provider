/**
 * The floating bar of a voice call, as macOS runs it: `osascript` with this text, which never changes, and AppKit.
 * What it shows comes in on its standard input, a JSON object per line; what is pressed goes out the same way:
 *
 *   in   { show, away, hidden, at, text, tone, canStop, stopText }   see lib/voice-bar.js
 *   out  { "do": "ready" | "stop" }
 *
 * It asks macOS for no permission, never becomes the active application and never takes the keyboard. It ends when its
 * input does, so it does not outlive DSH.
 */
export const BAR_SCRIPT = String.raw`
ObjC.import('AppKit');
ObjC.bindFunction('getppid', ['int', []]);
ObjC.bindFunction('exit', ['void', ['int']]);

const WIDTH = 344, HEIGHT = 48, PAD = 14;
const app = $.NSApplication.sharedApplication;
// No icon in the Dock, no menu, never in front by itself.
app.setActivationPolicy($.NSApplicationActivationPolicyAccessory);
const parent = $.getppid();
const input = $.NSFileHandle.fileHandleWithStandardInput;
const output = $.NSFileHandle.fileHandleWithStandardOutput;
// The application in front and since when, as far as seen here; the one the window with the call belongs to.
let rest = '', state = {}, front, since = 0, home, placed = false, built = false;
const began = Date.now(), SURE = 300;

function tell(what) { output.writeData($(JSON.stringify({ do: what }) + '\n').dataUsingEncoding($.NSUTF8StringEncoding)); }
function color(hex, alpha) {
  const part = (at) => parseInt(hex.substr(at, 2), 16) / 255;
  return $.NSColor.colorWithSRGBRedGreenBlueAlpha(part(0), part(2), part(4), alpha === undefined ? 1 : alpha);
}

ObjC.registerSubclass({ name: 'MgoBarPanel', superclass: 'NSPanel', methods: {
  canBecomeKeyWindow: { types: ['bool', []], implementation: () => false },
  canBecomeMainWindow: { types: ['bool', []], implementation: () => false },
} });
// The first click counts, though the window is never the active one.
ObjC.registerSubclass({ name: 'MgoBarButton', superclass: 'NSButton', methods: {
  'acceptsFirstMouse:': { types: ['bool', ['id']], implementation: () => true },
} });
ObjC.registerSubclass({ name: 'MgoBarView', superclass: 'NSView', methods: {
  viewDidChangeEffectiveAppearance: { types: ['void', []], implementation: () => { if (built) paint(); } },
} });
ObjC.registerSubclass({ name: 'MgoBarHub', superclass: 'NSObject', methods: {
  'stop:': { types: ['void', ['id']], implementation: () => { tell('stop'); } },
  'data:': { types: ['void', ['id']], implementation: () => { read(); } },
  'front:': { types: ['void', ['id']], implementation: () => { look(); } },
  'beat:': { types: ['void', ['id']], implementation: () => { if ($.getppid() !== parent) $.exit(0); } },
} });
const hub = $.MgoBarHub.alloc.init;

const panel = $.MgoBarPanel.alloc.initWithContentRectStyleMaskBackingDefer($.NSMakeRect(0, 0, WIDTH, HEIGHT), $.NSWindowStyleMaskBorderless | $.NSWindowStyleMaskNonactivatingPanel, $.NSBackingStoreBuffered, false);
panel.level = $.NSFloatingWindowLevel;
panel.collectionBehavior = $.NSWindowCollectionBehaviorCanJoinAllSpaces | $.NSWindowCollectionBehaviorFullScreenAuxiliary | $.NSWindowCollectionBehaviorStationary | $.NSWindowCollectionBehaviorIgnoresCycle;
panel.hidesOnDeactivate = false;
panel.releasedWhenClosed = false;
panel.opaque = false;
panel.backgroundColor = $.NSColor.clearColor;
panel.hasShadow = true;
panel.movableByWindowBackground = true;
// Asked to stay out of pictures of the screen; newer versions of macOS do not always follow.
panel.sharingType = $.NSWindowSharingNone;

const view = $.MgoBarView.alloc.initWithFrame($.NSMakeRect(0, 0, WIDTH, HEIGHT));
panel.contentView = view;

/** A filled shape with round corners. All colours are set here: a layer's would be bare pointers, which this language lets go of too early. */
function shape(x, y, width, height, radius) {
  const one = $.NSBox.alloc.initWithFrame($.NSMakeRect(x, y, width, height));
  one.boxType = $.NSBoxCustom;
  one.titlePosition = $.NSNoTitle;
  one.cornerRadius = radius;
  one.borderWidth = 0;
  view.addSubview(one);
  return one;
}
const card = shape(0, 0, WIDTH, HEIGHT, 14);
const dot = shape(PAD, 19.5, 9, 9, 4.5);
function label(x, y, width, height, size, weight) {
  const one = $.NSTextField.labelWithString($(''));
  one.frame = $.NSMakeRect(x, y, width, height);
  one.font = $.NSFont.systemFontOfSizeWeight(size, weight);
  one.lineBreakMode = $.NSLineBreakByTruncatingTail;
  view.addSubview(one);
  return one;
}
const status = label(PAD + 17, 15, WIDTH - PAD - 17 - 78, 18, 13, 0.3);

/** Lies over its shape and draws nothing but its title. */
function button(x, y, width, height, action) {
  const one = $.MgoBarButton.alloc.initWithFrame($.NSMakeRect(x, y, width, height));
  one.title = $('');
  one.bordered = false;
  one.focusRingType = $.NSFocusRingTypeNone;
  one.refusesFirstResponder = true;
  one.target = hub;
  one.action = action;
  view.addSubview(one);
  return one;
}
const edge = shape(WIDTH - 10 - 62, 10, 62, 28, 8);
const stop = button(WIDTH - 10 - 62, 10, 62, 28, 'stop:');
edge.fillColor = $.NSColor.clearColor;
edge.borderWidth = 1;
built = true;

function paint() {
  const dark = ObjC.unwrap(view.effectiveAppearance.bestMatchFromAppearancesWithNames($(['NSAppearanceNameAqua', 'NSAppearanceNameDarkAqua']))) === 'NSAppearanceNameDarkAqua';
  const ask = state.tone === 'ask';
  const line = dark ? color('ffffff', 0.14) : color('000000', 0.1);
  card.fillColor = ask ? color(dark ? '2d2618' : 'fff6e6') : color(dark ? '1b1c20' : 'ffffff');
  card.borderColor = ask ? color('f59e0b') : line;
  card.borderWidth = ask ? 2 : 1;
  dot.fillColor = color({ hear: 'e5484d', work: '16a34a', ask: 'f59e0b' }[state.tone] || '7d8591');
  status.textColor = ask ? color(dark ? 'fbbf60' : 'a04c05') : color(dark ? 'f0f1f3' : '17191d');
  edge.borderColor = line;
  stop.contentTintColor = state.canStop ? color(dark ? 'ff8080' : 'cf2525') : color(dark ? '6b7280' : 'a9b0ba');
}

/** Top right of the main screen, under the menu bar. Moved by the user it stays there, unless that place is gone. */
function place() {
  const frame = panel.frame;
  const screens = panel.screen.isNil() ? [] : [panel.screen];
  if (placed && screens.length) return;
  const room = $.NSScreen.screens.objectAtIndex(0).visibleFrame;
  panel.setFrameOrigin($.NSMakePoint(room.origin.x + room.size.width - frame.size.width - 16, room.origin.y + room.size.height - frame.size.height - 12));
  placed = true;
}

/**
 * Shown while the window with the call is not in front. Which application it belongs to is known once the page has said
 * that its window is in front at a time when the application in front had been the same for a moment, and still is: a
 * word that comes late, when the user has already gone on, says nothing about the one that is in front now. From then on
 * another one in front is enough. Until then the page's word counts, and if the front has changed since, it is shown.
 * Within the same application only a window that cannot be seen counts as left: its tab is behind another, or it is
 * minimized. Another window of the same application in front does not bring the bar.
 */
function look() {
  const now = $.NSWorkspace.sharedWorkspace.frontmostApplication;
  const pid = now.isNil() ? undefined : Number(now.processIdentifier);
  if (pid !== front) { if (front !== undefined) since = Date.now(); front = pid; }
  const here = state.away === false && state.at > 0;
  if (here && pid !== undefined && state.at - Math.max(since, began) >= SURE) home = pid;
  const away = home === undefined ? state.away === true || (here && since - state.at > SURE) : pid !== home || (state.away === true && state.hidden === true);
  const show = state.show === true && away;
  if (show === Boolean(panel.isVisible)) return;
  if (show) { place(); panel.orderFrontRegardless; } else panel.orderOut(null);
}

function take(line) {
  let next;
  try { next = JSON.parse(line); } catch (error) { return; }
  if (!next || typeof next !== 'object') return;
  state = next;
  status.stringValue = $(String(state.text || ''));
  stop.title = $(String(state.stopText || ''));
  stop.enabled = state.canStop === true;
  paint();
  look();
}

function read() {
  const data = input.availableData;
  if (Number(data.length) === 0) $.exit(0);
  // The other side writes ASCII only, so a piece never ends inside a letter.
  const lines = (rest + ObjC.unwrap($.NSString.alloc.initWithDataEncoding(data, $.NSUTF8StringEncoding))).split('\n');
  rest = lines.pop();
  for (const line of lines) if (line) take(line);
  input.waitForDataInBackgroundAndNotify;
}

$.NSNotificationCenter.defaultCenter.addObserverSelectorNameObject(hub, 'data:', $.NSFileHandleDataAvailableNotification, input);
$.NSWorkspace.sharedWorkspace.notificationCenter.addObserverSelectorNameObject(hub, 'front:', $.NSWorkspaceDidActivateApplicationNotification, null);
$.NSTimer.scheduledTimerWithTimeIntervalTargetSelectorUserInfoRepeats(1, hub, 'beat:', null, true).tolerance = 0.3;
input.waitForDataInBackgroundAndNotify;
look();
tell('ready');
app.run;
`;
