import 'dart:convert';

/// `{ surah, ayah, word }`, all 1-based. `word` indexes the ayah's words as the reference lists them (Uthmani text).
typedef WordRef = ({int surah, int ayah, int word});

/// The words a candidate's evidence covers.
typedef WordSpan = ({WordRef start, WordRef end});

/// Evidence supporting a single candidate word: exact phoneme matches, phonemes heard at all, and word phoneme length.
typedef WordSupport = ({int matched, int covered, int length});

/// One decoded phoneme inside a [LiveFrameEvent].
typedef LiveFramePhoneme = ({String p, double startMs, double endMs, double conf});

/// Peak prosodic Tajweed hold probabilities (`[0, 1]`) over one 320 ms audio chunk.
typedef LiveFrameHolds = ({double shadda, double ghunna, double madd});

/// Mean VAD probabilities (`[0, 1]`) over one 320 ms audio chunk.
typedef LiveFrameVad = ({double pause, double recitation, double nonSpeech});

/// Mean physical signal quality over one 320 ms audio chunk.
typedef LiveFrameSignalQuality = ({double snrNorm, double cleanProb});

/// Measured versus expected elongation counts for a `madd_natural` pronunciation note.
final class MaddDetail {
  MaddDetail._(Map<String, Object?> m)
      : held = (m['held'] as num).toDouble(),
        expected = (
          min: ((m['expected'] as Map)['min'] as num).toInt(),
          max: ((m['expected'] as Map)['max'] as num).toInt(),
        ),
        direction = m['direction'] as String,
        rule = m['rule'] as String;

  /// Approximate counts (harakat) the reciter held.
  final double held;

  /// Permitted Hafs range in harakat.
  final ({int min, int max}) expected;

  /// Whether the madd was cut short (`short`) or overheld (`long`).
  final String direction;

  /// Reference madd rule name (e.g. `tabii`, `munfasil`, `muttasil`, `lazim`, `aarid`, `leen`, `muttasil_waqf`).
  final String rule;
}

/// One engine event, schema v1 (docs/api.md#events-schema-v1), the same on every Tilawa platform.
///
/// Decoding is lenient: fields this version doesn't type are ignored, and an event type it doesn't know (or can't
/// read) arrives as [OtherEvent]. Every event keeps [json], the event exactly as the engine sent it, so a later
/// engine's fields and events need no plugin release.
sealed class TilawaEvent {
  const TilawaEvent(this.json);

  /// The event as the engine sent it, with every field.
  final String json;

  String get type;

  /// Decodes one event. Never throws on an event the engine sent.
  factory TilawaEvent.parse(String json) {
    final m = jsonDecode(json) as Map<String, Object?>;
    final type = m['type'] as String? ?? '';
    try {
      return switch (type) {
        'capabilities' => CapabilitiesEvent._(m, json),
        'position' => PositionEvent._(m, json),
        'checker' => CheckerEvent._(m, json),
        'live_frame' => LiveFrameEvent._(m, json),
        _ => OtherEvent(type, json),
      };
      // A field of an unexpected type (a later schema): keep the event rather than drop it.
    } on TypeError {
      return OtherEvent(type, json);
    }
  }
}

/// Sent first to every listener: what this model checks.
final class CapabilitiesEvent extends TilawaEvent {
  CapabilitiesEvent._(Map<String, Object?> m, super.json)
      : modelVersion = m['modelVersion'] as String,
        modelRelease = m['modelRelease'] as String?,
        referenceVersion = m['referenceVersion'] as String,
        supported = _strings(m['supported']),
        unsupported = _strings(m['unsupported']),
        sdkVersion = m['sdkVersion'] as String?,
        modelSha256 = m['modelSha256'] as String?,
        tier = m['tier'] as String?,
        backend = m['backend'] as String?;

  @override
  String get type => 'capabilities';

  /// The model's id, e.g. `tilawa-v6-lite-int8`.
  final String modelVersion;

  /// The model's registry version, e.g. `1`.
  final String? modelRelease;
  final String referenceVersion;

  /// Error classes this model checks (`wrong_word`, `omitted_word`, `added_word`, `skipped_passage`, ...).
  final List<String> supported;
  final List<String> unsupported;
  final String? sdkVersion;
  final String? modelSha256;
  final String? tier;
  final String? backend;
}

/// Where the reader is.
final class PositionEvent extends TilawaEvent {
  PositionEvent._(Map<String, Object?> m, super.json)
      : timeMs = (m['timeMs'] as num).toDouble(),
        audioMs = (m['audioMs'] as num?)?.toDouble(),
        speechMs = (m['speechMs'] as num?)?.toDouble(),
        referenceVersion = m['referenceVersion'] as String,
        state = m['state'] as String,
        expected = m['expected'] == null ? null : _word(m['expected']),
        observed = _candidates(m['observed']),
        hold = m['hold'] as String?,
        relocated = m['relocated'] == null ? null : _relocation(m['relocated']),
        spanHold = m['spanHold'] as bool? ?? false,
        withdrawn = [for (final w in m['withdrawn'] as List? ?? const []) _word(w)],
        hypotheses = _candidates(m['hypotheses']);

  @override
  String get type => 'position';

  /// Session clock: ms of audio received when this happened.
  final double timeMs;

  /// Audio consumed when the event was emitted, in ms.
  final double? audioMs;

  /// End time of the last non-breath phoneme heard when the event was emitted, in ms.
  final double? speechMs;
  final String referenceVersion;

  /// `acquiring`, `locked`, `ambiguous` or `lost` (an open set: later engines may add states).
  final String state;

  /// Memorization: the passage word the reader should be on. Null in free recitation.
  final WordRef? expected;

  /// Candidate places, best first. Can be empty.
  final List<PositionCandidate> observed;
  final String? hold;
  final ({WordRef from, WordRef to})? relocated;
  final bool spanHold;

  /// Words shown earlier that should go dark again.
  final List<WordRef> withdrawn;
  final List<PositionCandidate> hypotheses;
}

/// A possible mistake, keyed by [id] across its states. Show it once `confirmed` (or `suspected` with [due]), and
/// take it down if the same [id] later ends `resolved` or `uncertain`.
final class CheckerEvent extends TilawaEvent {
  CheckerEvent._(Map<String, Object?> m, super.json)
      : id = m['id'] as String,
        timeMs = (m['timeMs'] as num).toDouble(),
        state = m['state'] as String,
        errorClass = m['errorClass'] as String,
        location = _word(m['location']),
        expected = m['expected'] as String?,
        observed = m['observed'] as String?,
        confidence = (m['confidence'] as num).toDouble(),
        occurrence = m['occurrence'] as int?,
        due = m['due'] as bool? ?? false,
        madd = m['madd'] is Map ? MaddDetail._((m['madd']! as Map).cast<String, Object?>()) : null;

  @override
  String get type => 'checker';

  final String id;
  final double timeMs;

  /// `suspected`, `confirmed`, `resolved` or `uncertain` (an open set).
  final String state;

  /// `wrong_word`, `omitted_word`, `added_word`, `skipped_passage`, ... (an open set).
  final String errorClass;

  /// The word the mistake is at. For `skipped_passage`, the first skipped word.
  final WordRef location;

  /// Phonemes expected there.
  final String? expected;

  /// Phonemes heard.
  final String? observed;
  final double confidence;
  final int? occurrence;

  /// A suspected omission the reader has read past: show it as a word still owed.
  final bool due;

  /// Measured and expected elongation counts for `madd_natural` events.
  final MaddDetail? madd;
}

/// Opt-in real-time acoustic frame emitted per 320 ms chunk when `SessionPolicy.emitLiveFrames` is `true`.
final class LiveFrameEvent extends TilawaEvent {
  LiveFrameEvent._(Map<String, Object?> m, super.json)
      : audioMs = (m['audioMs'] as num).toDouble(),
        phonemes = _livePhonemes(m['phonemes']),
        holds = _holds(m['holds']),
        vad = _vad(m['vad']),
        signalQuality = _signalQuality(m['signalQuality']);

  @override
  String get type => 'live_frame';

  /// Audio consumed so far, in ms.
  final double audioMs;

  /// Decoded phonemes emitted in this chunk only.
  final List<LiveFramePhoneme> phonemes;

  /// Peak Tajweed prosody hold probabilities (`shadda`, `ghunna`, `madd`) for this chunk.
  final LiveFrameHolds holds;

  /// Mean VAD probabilities (`pause`, `recitation`, `nonSpeech`) for this chunk.
  final LiveFrameVad vad;

  /// Mean signal quality (`snrNorm`, `cleanProb`) for this chunk.
  final LiveFrameSignalQuality signalQuality;
}

/// An event type this version doesn't know (a later engine's). Read its fields from [json].
final class OtherEvent extends TilawaEvent {
  const OtherEvent(this.type, super.json);

  @override
  final String type;
}

/// A candidate place.
final class PositionCandidate {
  PositionCandidate._(Map<String, Object?> m)
      : word = _word(m['word']),
        span = (start: _word((m['span'] as Map)['start']), end: _word((m['span'] as Map)['end'])),
        confidence = (m['confidence'] as num).toDouble(),
        cost = (m['cost'] as num).toDouble(),
        per = (m['per'] as num).toDouble(),
        support = m['support'] == null ? null : _support(m['support']),
        prefix = m['prefix'] as String?;

  /// The most recently recited word.
  final WordRef word;
  final WordSpan span;
  final double confidence;
  final double cost;
  final double per;

  /// The named word's own phoneme evidence (`matched`, `covered`, `length`).
  final WordSupport? support;
  final String? prefix;
}

WordRef _word(Object? o) {
  final m = o as Map<String, Object?>;
  return (surah: m['surah'] as int, ayah: m['ayah'] as int, word: m['word'] as int);
}

WordSupport _support(Object? o) {
  final m = o as Map<String, Object?>;
  return (
    matched: (m['matched'] as num).toInt(),
    covered: (m['covered'] as num).toInt(),
    length: (m['length'] as num).toInt(),
  );
}

List<LiveFramePhoneme> _livePhonemes(Object? o) => [
      for (final item in o as List? ?? const [])
        (
          p: (item as Map)['p'] as String,
          startMs: (item['startMs'] as num).toDouble(),
          endMs: (item['endMs'] as num).toDouble(),
          conf: (item['conf'] as num).toDouble(),
        ),
    ];

LiveFrameHolds _holds(Object? o) {
  final m = o as Map<String, Object?>;
  return (
    shadda: (m['shadda'] as num).toDouble(),
    ghunna: (m['ghunna'] as num).toDouble(),
    madd: (m['madd'] as num).toDouble(),
  );
}

LiveFrameVad _vad(Object? o) {
  final m = o as Map<String, Object?>;
  return (
    pause: (m['pause'] as num).toDouble(),
    recitation: (m['recitation'] as num).toDouble(),
    nonSpeech: (m['nonSpeech'] as num).toDouble(),
  );
}

LiveFrameSignalQuality _signalQuality(Object? o) {
  final m = o as Map<String, Object?>;
  return (
    snrNorm: (m['snrNorm'] as num).toDouble(),
    cleanProb: (m['cleanProb'] as num).toDouble(),
  );
}

({WordRef from, WordRef to}) _relocation(Object? o) {
  final m = o as Map<String, Object?>;
  return (from: _word(m['from']), to: _word(m['to']));
}

List<String> _strings(Object? o) => [for (final s in o as List) s as String];

List<PositionCandidate> _candidates(Object? o) =>
    [for (final c in o as List? ?? const []) PositionCandidate._(c as Map<String, Object?>)];
