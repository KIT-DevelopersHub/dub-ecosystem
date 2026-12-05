import 'package:flutter/gestures.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:flutter_inappwebview_windows/src/in_app_webview/custom_platform_view.dart';

// Regression tests for the Dub-vendored Windows scroll fix — see
// [WheelScrollGate] in custom_platform_view.dart and
// apps/de1-desktop/third_party/README.md for the root cause.

Duration ms(int v) => Duration(milliseconds: v);

/// What the native side does with a forwarded delta (`kScrollMultiplier`).
int nativeUnits(double delta) => (delta * 6).truncate();

void main() {
  group('WheelScrollGate', () {
    test('mouse wheel notch is forwarded at once on the vertical axis', () {
      final gate = WheelScrollGate();
      final d = gate.add(0, -100, ms(0))!;
      expect(d.dx, 0);
      expect(nativeUnits(d.dy), -600);
    });

    test(
        'trackpad swipe that starts with horizontal jitter never sends '
        'horizontal (the remaining "sometimes" bug)', () {
      final gate = WheelScrollGate();
      final sent = <ScrollAxisDelta>[];
      // First updates are x-dominant; the gesture is clearly vertical overall.
      final samples = [(0.6, 0.2), (0.8, 0.5), (0.4, 2.0), (0.3, 3.0)];
      var t = 0;
      for (final s in samples) {
        final d = gate.add(s.$1, s.$2, ms(t += 8));
        if (d != null) sent.add(d);
      }
      for (var i = 0; i < 20; i++) {
        final d = gate.add(i.isEven ? 1.5 : -1.5, 4, ms(t += 8));
        if (d != null) sent.add(d);
      }
      expect(gate.lockedAxis, Axis.vertical);
      expect(sent, isNotEmpty);
      expect(sent.every((d) => d.dx == 0), isTrue);
    });

    test('separate WM_MOUSEHWHEEL events are dropped inside a vertical sequence',
        () {
      final gate = WheelScrollGate();
      expect(gate.add(0, -20, ms(0))!.dy, lessThan(0));
      expect(gate.add(15, 0, ms(30)), isNull);
      expect(gate.add(0, -20, ms(60))!.dy, lessThan(0));
    });

    test('deliberate horizontal swipe locks horizontal', () {
      final gate = WheelScrollGate();
      ScrollAxisDelta? d;
      for (var i = 0; i < 4; i++) {
        d = gate.add(3, 0.4, ms(i * 8)) ?? d;
      }
      expect(gate.lockedAxis, Axis.horizontal);
      expect(d!.dy, 0);
      expect(d.dx, greaterThan(0));
    });

    test('axis is re-chosen after Chromium latching timeout (500 ms)', () {
      final gate = WheelScrollGate();
      gate.add(0, -20, ms(0));
      expect(gate.lockedAxis, Axis.vertical);
      expect(gate.add(20, 0, ms(400)), isNull);
      final d = gate.add(20, 0, ms(1000))!;
      expect(gate.lockedAxis, Axis.horizontal);
      expect(d.dx, greaterThan(0));
    });

    test('slow pan below 1/6 px per update still scrolls (remainder carried)',
        () {
      final gate = WheelScrollGate();
      gate.add(0, 5, ms(0)); // lock vertical
      var units = 0;
      for (var i = 1; i <= 60; i++) {
        final d = gate.add(0, 0.1, ms(i * 8));
        if (d != null) units += nativeUnits(d.dy);
      }
      // 60 * 0.1 px = 6 px = 36 native units; truncation alone would give 0.
      expect(units, inInclusiveRange(35, 36));
    });

    test('native truncation lands on the intended unit count', () {
      final gate = WheelScrollGate();
      for (final v in [-100.0, -1.0 / 3, 7.0, 0.5, 33.3]) {
        gate.reset();
        gate.add(0, v.sign * 10, ms(0));
        final d = gate.add(0, v, ms(1));
        if (d == null) continue;
        expect(nativeUnits(d.dy), (v * 6).truncate(), reason: 'v=$v');
      }
    });

    test('never forwards both axes in the same update', () {
      final gate = WheelScrollGate();
      for (var i = 0; i < 200; i++) {
        final d = gate.add((i % 7) - 3.0, (i % 5) - 2.0, ms(i * 97));
        if (d != null) expect(d.dx == 0 || d.dy == 0, isTrue);
      }
    });
  });

  group('CustomPlatformView wheel routing', () {
    late List<MethodCall> viewCalls;

    setUp(() {
      viewCalls = [];
      final messenger =
          TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger;
      messenger.setMockMethodCallHandler(
        const MethodChannel('com.pichillilorenzo/flutter_inappwebview_manager'),
        (call) async => call.method == 'createInAppWebView' ? 1 : null,
      );
      messenger.setMockMethodCallHandler(
        const MethodChannel('com.pichillilorenzo/custom_platform_view_1'),
        (call) async {
          viewCalls.add(call);
          return null;
        },
      );
      messenger.setMockMethodCallHandler(
        const MethodChannel(
            'com.pichillilorenzo/custom_platform_view_1_events'),
        (call) async => null,
      );
    });

    testWidgets(
        'wheel without prior hover syncs the cursor first, then scrolls '
        '(stale native cursor after an overlay closes)', (tester) async {
      await tester.pumpWidget(const Directionality(
        textDirection: TextDirection.ltr,
        child: CustomPlatformView(),
      ));
      await tester.pump();

      final pointer = TestPointer(1, PointerDeviceKind.mouse);
      // `add` places the pointer without a hover, like a cursor that only
      // hovered an overlay before it closed.
      await tester.sendEventToBinding(
          pointer.addPointer(location: const Offset(300, 200)));
      await tester.sendEventToBinding(pointer.scroll(const Offset(0, 100)));
      await tester.pump();

      final relevant = viewCalls
          .where((c) => c.method == 'setCursorPos' || c.method == 'setScrollDelta')
          .toList();
      expect(relevant.map((c) => c.method),
          ['setCursorPos', 'setScrollDelta']);
      expect(relevant[0].arguments, [300.0, 200.0]);
      final delta = (relevant[1].arguments as List).cast<double>();
      expect(delta[0], 0);
      expect(nativeUnits(delta[1]), -600);
    });

    testWidgets('trackpad pan with leading x jitter sends no horizontal wheel',
        (tester) async {
      await tester.pumpWidget(const Directionality(
        textDirection: TextDirection.ltr,
        child: CustomPlatformView(),
      ));
      await tester.pump();

      final pointer = TestPointer(2, PointerDeviceKind.trackpad);
      const at = Offset(100, 100);
      await tester.sendEventToBinding(pointer.panZoomStart(at));
      var pan = Offset.zero;
      for (final step in const [
        Offset(0.6, 0.2),
        Offset(0.8, 0.5),
        Offset(0.4, 3),
        Offset(-0.5, 4),
        Offset(0.3, 4),
      ]) {
        pan += step;
        await tester.sendEventToBinding(pointer.panZoomUpdate(at, pan: pan));
      }
      await tester.sendEventToBinding(pointer.panZoomEnd());
      await tester.pump();

      final scrolls = viewCalls
          .where((c) => c.method == 'setScrollDelta')
          .map((c) => (c.arguments as List).cast<double>())
          .toList();
      expect(scrolls, isNotEmpty);
      expect(scrolls.every((d) => d[0] == 0), isTrue);
    });
  });
}
