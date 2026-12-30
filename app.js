/* ==========================================================================
   Генератор дисклеймер-видео — логика приложения
   Работает офлайн по file://: без модулей, сети, eval и внешних библиотек.
   ========================================================================== */

(function () {
  'use strict';

  /* ========================================================================
     Константы и справочники
     ======================================================================== */

  // Системный стек шрифтов: ничего не загружаем из сети.
  var FONT_STACK = '"Inter", "Segoe UI", Roboto, Arial, sans-serif';
  var FONT_WEIGHT = 600;
  var LINE_HEIGHT_RATIO = 1.25;      // межстрочный интервал
  var PARAGRAPH_GAP_RATIO = 0.35;    // добавка между абзацами (в долях от строки)
  var SAFE_MARGIN_RATIO = 0.08;      // безопасные отступы ~8% с каждой стороны
  var MAX_LINES = 8;                 // рекомендуемый максимум строк
  var MAX_FONT_SIZE = 76;            // верхний предел кегля, px
  var MIN_FONT_SIZE = 4;             // абсолютный минимум для длинных текстов в пределах лимита
  var FADE_IN_SECONDS = 0.5;         // длительность плавного появления
  var LUMINANCE_THRESHOLD = 0.45;    // порог выбора светлого/тёмного текста
  var PREVIEW_FPS = 30;              // частота обновления превью
  var VIDEO_FPS = 30;                // частота кадров видеопотока
  var RECORD_FRAME_INTERVAL_MS = 1000 / VIDEO_FPS; // гейт отрисовки кадров записи
  var RECORD_TIMESLICE_MS = 1000;    // собираем данные записи раз в секунду
  var STOP_TIMER_GRACE_MS = 150;     // страховочный таймер срабатывает чуть позже абсолютного дедлайна
  var STOP_WATCHDOG_MS = 8000;       // страховка, если браузер не прислал onstop
  var REVOKE_DELAY_MS = 2500;        // задержка перед освобождением blob-URL
  var TEXT_INPUT_DEBOUNCE_MS = 120;  // задержка пересчёта раскладки при вводе текста
  var MAX_TEXT_LENGTH = 2000;        // жёсткий лимит длины (как у maxlength, в UTF-16 code units)
  var MAX_IMAGE_BYTES = 25 * 1024 * 1024;
  var MAX_IMAGE_PIXELS = 40 * 1000 * 1000; // ~40 Мп
  var MIN_DURATION = 1;
  var MAX_DURATION = 300;
  var DEFAULT_DURATION = 10;
  var MAX_RECOMMENDED_CHARS = 600;

  var ALLOWED_IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];

  var HIDDEN_RECORDING_MESSAGE = 'Вкладка была скрыта или окно свёрнуто — запись остановлена, чтобы ролик не получился битым. Файл не сохранён: вернитесь на вкладку и попробуйте снова.';
  var CANCEL_RECORDING_MESSAGE = 'Запись отменена — файл не сохранён.';

  // Сегментер для графем: эмодзи и составные символы не должны разрываться при переносе.
  var graphemeSegmenter = null;
  try {
    if (typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function') {
      graphemeSegmenter = new Intl.Segmenter('ru', { granularity: 'grapheme' });
    }
  } catch (error) {
    graphemeSegmenter = null;
  }

  var TEMPLATES = [
    {
      id: 'medical',
      text: 'Материал носит информационный характер и не является медицинской рекомендацией. Не занимайтесь самолечением — обратитесь к врачу.'
    },
    {
      id: 'finance',
      text: 'Материал не является инвестиционной рекомендацией. Доходность в прошлом не гарантирует доходность в будущем. Инвестиции связаны с риском потери средств.'
    },
    {
      id: 'ads',
      text: 'Реклама. Публикация содержит рекламную информацию. Ссылка может быть партнёрской — это не влияет на стоимость для вас.'
    },
    {
      id: 'adult',
      text: '18+ Материал предназначен для лиц старше 18 лет. Распространение среди несовершеннолетних запрещено.'
    },
    {
      id: 'ai',
      text: 'Контент создан с использованием искусственного интеллекта. Возможны неточности — проверяйте важную информацию.'
    },
    {
      id: 'opinion',
      text: 'Это личное мнение автора, а не официальная позиция какой-либо организации.'
    },
    {
      id: 'offer',
      text: 'Информация на этом видео носит ознакомительный характер и не является публичной офертой.'
    },
    {
      id: 'education',
      text: 'Результат не гарантирован и зависит от ваших усилий. Материал не заменяет профессиональную консультацию.'
    },
    {
      id: 'giveaway',
      text: 'Розыгрыш не связан с Telegram и не спонсируется им. Правила и сроки — в описании к публикации.'
    },
    {
      id: 'custom',
      text: ''
    }
  ];

  var ASPECTS = [
    { id: '16x9', label: '16:9', width: 1280, height: 720 },
    { id: '9x16', label: '9:16', width: 720, height: 1280 },
    { id: '1x1', label: '1:1', width: 1080, height: 1080 },
    { id: '4x5', label: '4:5', width: 1080, height: 1350 }
  ];

  // Цепочки mimeType строго по приоритету: первый поддерживаемый вариант.
  var FORMATS = {
    webm: {
      ext: 'webm',
      mimeCandidates: ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm']
    },
    mp4: {
      ext: 'mp4',
      mimeCandidates: ['video/mp4;codecs=avc1.42E01E', 'video/mp4']
    }
  };

  // Палитры фона. Те же цвета используются в CSS-образцах тем.
  var THEMES = {
    dark: {
      from: '#0b1220', to: '#1e293b', glow: '#38bdf8', glowAlpha: 0.18
    },
    light: {
      from: '#f8fafc', to: '#dbe4f0', glow: '#818cf8', glowAlpha: 0.16
    },
    accent: {
      from: '#4338ca', to: '#be185d', glow: '#ffffff', glowAlpha: 0.22
    },
    emerald: {
      from: '#022c22', to: '#0f766e', glow: '#6ee7b7', glowAlpha: 0.22
    },
    sunset: {
      from: '#7c2d12', to: '#be123c', glow: '#fdba74', glowAlpha: 0.25
    },
    graphite: {
      from: '#111827', to: '#374151', glow: '#94a3b8', glowAlpha: 0.20
    }
  };

  var TEXT_LIGHT = '#f8fafc';
  var TEXT_DARK = '#0b1220';

  /* ========================================================================
     DOM-элементы
     ======================================================================== */

  var els = {
    controlsFieldset: document.getElementById('controlsFieldset'),
    text: document.getElementById('disclaimerText'),
    charCount: document.getElementById('charCount'),
    fitInfo: document.getElementById('fitInfo'),
    textMessage: document.getElementById('textMessage'),
    durationButtons: Array.prototype.slice.call(document.querySelectorAll('.preset-btn')),
    durationCustom: document.getElementById('durationCustom'),
    durationError: document.getElementById('durationError'),
    formatMessage: document.getElementById('formatMessage'),
    showTimer: document.getElementById('showTimer'),
    fadeIn: document.getElementById('fadeIn'),
    bgImage: document.getElementById('bgImage'),
    fileDrop: document.getElementById('fileDrop'),
    imageStatus: document.getElementById('imageStatus'),
    removeImageBtn: document.getElementById('removeImageBtn'),
    frameMeta: document.getElementById('frameMeta'),
    previewStage: document.getElementById('previewStage'),
    canvasWrap: document.getElementById('canvasWrap'),
    canvas: document.getElementById('previewCanvas'),
    recBadge: document.getElementById('recBadge'),
    recBadgeTime: document.getElementById('recBadgeTime'),
    downloadBtn: document.getElementById('downloadBtn'),
    downloadBtnLabel: document.getElementById('downloadBtnLabel'),
    fileNameHint: document.getElementById('fileNameHint'),
    progressPanel: document.getElementById('progressPanel'),
    progressTrack: document.getElementById('progressTrack'),
    progressFill: document.getElementById('progressFill'),
    progressPercent: document.getElementById('progressPercent'),
    progressRemaining: document.getElementById('progressRemaining'),
    cancelRecordBtn: document.getElementById('cancelRecordBtn'),
    recordStatus: document.getElementById('recordStatus'),
    recordingNote: document.getElementById('recordingNote'),
    pngBtn: document.getElementById('pngBtn'),
    copyBtn: document.getElementById('copyBtn'),
    utilityStatus: document.getElementById('utilityStatus'),
    templateRadios: Array.prototype.slice.call(document.querySelectorAll('input[name="template"]')),
    aspectRadios: Array.prototype.slice.call(document.querySelectorAll('input[name="aspect"]')),
    formatRadios: Array.prototype.slice.call(document.querySelectorAll('input[name="videoFormat"]')),
    themeRadios: Array.prototype.slice.call(document.querySelectorAll('input[name="theme"]'))
  };

  /* ========================================================================
     Состояние
     ======================================================================== */

  var state = {
    templateId: TEMPLATES[0].id,
    duration: DEFAULT_DURATION,
    lastValidDuration: DEFAULT_DURATION,
    aspectId: '9x16',
    formatKind: 'webm',
    themeId: 'dark',
    showTimer: true,
    fadeIn: true,
    image: null // { element: HTMLImageElement, name: string, luminance: number|null }
  };

  var capabilities = {
    canRecord: false,
    mimeTypes: { webm: null, mp4: null }
  };

  var ctx = null;
  var layoutCache = { key: '', layout: null };
  var recording = null;
  var previewRafId = null;
  var previewLastPaint = 0;
  var previewEpoch = performance.now();
  var previewStageVisible = true;
  var imageLoadToken = 0;
  var lastMeasuredStageWidth = -1;
  var textDebounceTimer = null;
  var lastCharCountText = null;
  var lastTextNotice = null;
  var lastTextTone = null;

  /* ========================================================================
     Вспомогательные функции
     ======================================================================== */

  function clamp(value, min, max) {
    return Math.min(max, Math.max(min, value));
  }

  function plural(number, one, few, many) {
    var mod10 = Math.abs(number) % 10;
    var mod100 = Math.abs(number) % 100;
    if (mod10 === 1 && mod100 !== 11) return one;
    if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return few;
    return many;
  }

  // Разбивает строку на графемы: составные эмодзи и суррогатные пары остаются целыми.
  function splitGraphemes(value) {
    var text = String(value);
    if (graphemeSegmenter && typeof Array.from === 'function') {
      return Array.from(graphemeSegmenter.segment(text), function (part) {
        return part.segment;
      });
    }
    return typeof Array.from === 'function' ? Array.from(text) : text.split('');
  }

  // Счётчик символов: одна графема (включая составной эмодзи) — один символ.
  function countCharacters(text) {
    return splitGraphemes(text).length;
  }

  function isTextOverLimit(text) {
    // Как и maxlength, жёсткий лимит считаем в UTF-16 code units.
    return text.length > MAX_TEXT_LENGTH;
  }

  function isAllowedImageType(type) {
    return ALLOWED_IMAGE_TYPES.indexOf(String(type || '').toLowerCase()) !== -1;
  }

  function formatMegapixels(pixels) {
    return (pixels / 1000000).toFixed(1).replace('.', ',');
  }

  function getTemplate(id) {
    for (var i = 0; i < TEMPLATES.length; i += 1) {
      if (TEMPLATES[i].id === id) return TEMPLATES[i];
    }
    return TEMPLATES[0];
  }

  function getAspect(id) {
    var wanted = id || state.aspectId;
    for (var i = 0; i < ASPECTS.length; i += 1) {
      if (ASPECTS[i].id === wanted) return ASPECTS[i];
    }
    // ASPECTS[1] — 9:16, формат по умолчанию.
    return ASPECTS[1];
  }

  function getCheckedValue(radios) {
    for (var i = 0; i < radios.length; i += 1) {
      if (radios[i].checked) return radios[i].value;
    }
    return null;
  }

  function isDurationValid(value) {
    return typeof value === 'number' && Number.isInteger(value) && value >= MIN_DURATION && value <= MAX_DURATION;
  }

  function isFormatReady() {
    return Boolean(state.formatKind && capabilities.mimeTypes[state.formatKind]);
  }

  function formatClock(seconds) {
    var total = Math.max(0, Math.floor(seconds));
    var minutes = Math.floor(total / 60);
    var rest = total % 60;
    return minutes + ':' + String(rest).padStart(2, '0');
  }

  function getErrorMessage(error) {
    if (error && typeof error.message === 'string' && error.message.trim()) {
      return error.message.trim();
    }
    return 'неизвестная ошибка';
  }

  function setStatus(element, baseClass, text, tone) {
    element.textContent = text;
    element.className = baseClass + (tone ? ' is-' + tone : '');
  }

  function setRecordStatus(text, tone) {
    setStatus(els.recordStatus, 'record-status', text, tone || '');
  }

  function setUtilityStatus(text, tone) {
    setStatus(els.utilityStatus, 'utility-status', text, tone || '');
  }

  function setImageStatus(text, tone) {
    setStatus(els.imageStatus, 'image-status', text, tone || '');
  }

  function setButtonDescription(button, id) {
    if (id) button.setAttribute('aria-describedby', id);
    else button.removeAttribute('aria-describedby');
  }

  // Ошибка загрузки фона не должна скрывать, какая картинка осталась активной.
  function setImageError(message) {
    var suffix = state.image ? ' Текущий фон сохранён: ' + state.image.name + '.' : '';
    setImageStatus(message + suffix, 'error');
  }

  /* ========================================================================
     Цвет и контраст
     ======================================================================== */

  function hexToRgb(hex) {
    var clean = String(hex).replace('#', '');
    if (clean.length === 3) {
      clean = clean.charAt(0) + clean.charAt(0) + clean.charAt(1) + clean.charAt(1) + clean.charAt(2) + clean.charAt(2);
    }
    var value = parseInt(clean, 16);
    return [(value >> 16) & 255, (value >> 8) & 255, value & 255];
  }

  function hexToRgba(hex, alpha) {
    var rgb = hexToRgb(hex);
    return 'rgba(' + rgb[0] + ', ' + rgb[1] + ', ' + rgb[2] + ', ' + alpha + ')';
  }

  function relativeLuminance(rgb) {
    var channels = [];
    for (var i = 0; i < 3; i += 1) {
      var value = rgb[i] / 255;
      channels.push(value <= 0.04045 ? value / 12.92 : Math.pow((value + 0.055) / 1.055, 2.4));
    }
    return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
  }

  // Средняя яркость темы: по ней выбирается светлый или тёмный текст.
  Object.keys(THEMES).forEach(function (key) {
    var theme = THEMES[key];
    theme.luminance = (relativeLuminance(hexToRgb(theme.from)) + relativeLuminance(hexToRgb(theme.to))) / 2;
  });

  function resolveLuminance(config) {
    if (config.image && typeof config.image.luminance === 'number' && isFinite(config.image.luminance)) {
      return config.image.luminance;
    }
    return config.theme.luminance;
  }

  // Подложка и цвет текста подбираются парой, поэтому текст читается на любом фоне.
  function getPalette(luminance) {
    if (luminance <= LUMINANCE_THRESHOLD) {
      return {
        color: TEXT_LIGHT,
        panel: 'rgba(2, 6, 23, 0.62)',
        panelStroke: 'rgba(255, 255, 255, 0.14)',
        shadow: 'rgba(0, 0, 0, 0.38)',
        timerTrack: 'rgba(255, 255, 255, 0.24)',
        timerFill: '#ffffff'
      };
    }
    return {
      color: TEXT_DARK,
      panel: 'rgba(255, 255, 255, 0.84)',
      panelStroke: 'rgba(15, 23, 42, 0.10)',
      shadow: 'rgba(15, 23, 42, 0.24)',
      timerTrack: 'rgba(15, 23, 42, 0.16)',
      timerFill: '#0f172a'
    };
  }

  /* ========================================================================
     Раскладка и авто-подбор кегля
     ======================================================================== */

  function fontString(size) {
    return FONT_WEIGHT + ' ' + size + 'px ' + FONT_STACK;
  }

  // Перенос по словам через measureText. Слова длиннее строки режутся по символам.
  function wrapParagraph(context, paragraph, maxWidth) {
    var normalized = paragraph.replace(/\s+/g, ' ').trim();
    if (!normalized) return [''];

    var words = normalized.split(' ');
    var lines = [];
    var current = '';

    function fits(value) {
      return context.measureText(value).width <= maxWidth + 0.01;
    }

    for (var w = 0; w < words.length; w += 1) {
      var word = words[w];
      var candidate = current ? current + ' ' + word : word;

      if (fits(candidate)) {
        current = candidate;
        continue;
      }

      if (current) {
        lines.push(current);
        current = '';
      }

      if (fits(word)) {
        current = word;
        continue;
      }

      // Очень длинное слово без пробелов: переносим по графемам,
      // чтобы не разрывать суррогатные пары и составные эмодзи.
      var graphemes = splitGraphemes(word);
      var chunk = '';
      for (var c = 0; c < graphemes.length; c += 1) {
        var symbol = graphemes[c];
        if (chunk && !fits(chunk + symbol)) {
          lines.push(chunk);
          chunk = symbol;
        } else {
          chunk += symbol;
        }
      }
      current = chunk;
    }

    if (current) lines.push(current);
    return lines.length ? lines : [''];
  }

  // Строит раскладку для конкретного кегля: абзацы -> строки -> высоты.
  function buildLayoutAtSize(context, width, height, text, fontSize) {
    var safePadX = Math.round(width * SAFE_MARGIN_RATIO);
    var safePadY = Math.round(height * SAFE_MARGIN_RATIO);
    var availableWidth = width - safePadX * 2;
    var availableHeight = height - safePadY * 2;
    var lineHeight = fontSize * LINE_HEIGHT_RATIO;
    var paragraphGap = lineHeight * PARAGRAPH_GAP_RATIO;

    context.font = fontString(fontSize);

    var paragraphs = String(text).replace(/\r\n?/g, '\n').split('\n');
    var blocks = [];
    var lineCount = 0;
    var maxLineWidth = 0;
    var totalHeight = 0;

    for (var p = 0; p < paragraphs.length; p += 1) {
      var lines = wrapParagraph(context, paragraphs[p], availableWidth);
      blocks.push(lines);
      lineCount += lines.length;
      totalHeight += lines.length * lineHeight;

      for (var l = 0; l < lines.length; l += 1) {
        var lineWidth = context.measureText(lines[l]).width;
        if (lineWidth > maxLineWidth) maxLineWidth = lineWidth;
      }
    }

    totalHeight += Math.max(0, blocks.length - 1) * paragraphGap;

    return {
      fontSize: fontSize,
      blocks: blocks,
      lineCount: lineCount,
      maxLineWidth: maxLineWidth,
      lineHeight: lineHeight,
      paragraphGap: paragraphGap,
      totalHeight: totalHeight,
      availableWidth: availableWidth,
      availableHeight: availableHeight,
      fits: false,
      relaxedLines: false
    };
  }

  // Бинарный поиск максимального кегля, который удовлетворяет ограничениям.
  // maxLines === null означает «без ограничения по числу строк».
  function findBestLayout(context, width, height, text, minFont, maxFont, maxLines) {
    var low = minFont;
    var high = maxFont;
    var best = null;

    while (low <= high) {
      var middle = Math.floor((low + high) / 2);
      var candidate = buildLayoutAtSize(context, width, height, text, middle);
      var withinLines = maxLines === null || candidate.lineCount <= maxLines;
      var fits = withinLines && candidate.totalHeight <= candidate.availableHeight + 0.5;

      if (fits) {
        best = candidate;
        low = middle + 1;
      } else {
        high = middle - 1;
      }
    }

    if (best) return { layout: best, fits: true };
    return { layout: buildLayoutAtSize(context, width, height, text, minFont), fits: false };
  }

  function buildBestLayout(context, width, height, text) {
    var minDimension = Math.min(width, height);
    var maxFont = clamp(Math.round(minDimension * 0.075), 24, MAX_FONT_SIZE);
    var readableMinFont = Math.max(8, Math.round(minDimension * 0.011));

    // 1. Обычный режим: максимум 8 строк и читаемый минимальный кегль.
    var result = findBestLayout(context, width, height, text, readableMinFont, maxFont, MAX_LINES);
    var relaxedLines = false;

    if (!result.fits) {
      // 2. В 8 строк текст не влезает даже минимальным кеглем. Снимаем ограничение
      //    по строкам, но оставляем читаемый минимум и безопасную зону ~8%.
      var relaxed = findBestLayout(context, width, height, text, readableMinFont, maxFont, null);
      if (relaxed.fits) {
        result = relaxed;
        relaxedLines = true;
      } else {
        // 3. Текст в пределах жёсткого лимита (maxlength=2000): разрешаем минимальный
        //    кегль и любое число строк. Если и так не влезает — layout.fits останется false.
        result = findBestLayout(context, width, height, text, MIN_FONT_SIZE, maxFont, null);
        relaxedLines = true;
      }
    }

    var layout = result.layout;
    layout.fits = result.fits;
    layout.relaxedLines = relaxedLines && result.fits;
    return layout;
  }

  function getLayout(context, width, height, text) {
    var key = width + 'x' + height + '|' + text;
    if (layoutCache.key === key && layoutCache.layout) return layoutCache.layout;

    var layout = buildBestLayout(context, width, height, text);
    layoutCache.key = key;
    layoutCache.layout = layout;
    return layout;
  }

  /* ========================================================================
     Отрисовка кадра
     ======================================================================== */

  function roundedRectPath(context, x, y, width, height, radius) {
    var r = Math.max(0, Math.min(radius, width / 2, height / 2));
    context.beginPath();
    context.moveTo(x + r, y);
    context.arcTo(x + width, y, x + width, y + height, r);
    context.arcTo(x + width, y + height, x, y + height, r);
    context.arcTo(x, y + height, x, y, r);
    context.arcTo(x, y, x + width, y, r);
    context.closePath();
  }

  // Рисует картинку-фон с заполнением кадра (cover) и центрированием.
  function drawImageCover(context, image, width, height) {
    var imageWidth = image.naturalWidth || image.width;
    var imageHeight = image.naturalHeight || image.height;
    if (!imageWidth || !imageHeight) return;

    var scale = Math.max(width / imageWidth, height / imageHeight);
    var drawWidth = imageWidth * scale;
    var drawHeight = imageHeight * scale;
    context.imageSmoothingEnabled = true;
    context.imageSmoothingQuality = 'high';
    context.drawImage(image, (width - drawWidth) / 2, (height - drawHeight) / 2, drawWidth, drawHeight);
  }

  function drawBackground(context, config, width, height) {
    var theme = config.theme;

    var gradient = context.createLinearGradient(0, 0, width, height);
    gradient.addColorStop(0, theme.from);
    gradient.addColorStop(1, theme.to);
    context.fillStyle = gradient;
    context.fillRect(0, 0, width, height);

    // Мягкое цветное свечение в правом верхнем углу.
    var glowRadius = Math.max(width, height) * 0.85;
    var glowX = width * 0.82;
    var glowY = height * 0.14;
    var glow = context.createRadialGradient(glowX, glowY, 0, glowX, glowY, glowRadius);
    glow.addColorStop(0, hexToRgba(theme.glow, theme.glowAlpha));
    glow.addColorStop(1, hexToRgba(theme.glow, 0));
    context.fillStyle = glow;
    context.fillRect(0, 0, width, height);

    if (config.image && config.image.element) {
      drawImageCover(context, config.image.element, width, height);
    }
  }

  function drawTextBlock(context, config, layout, palette, alpha) {
    var width = config.width;
    var height = config.height;
    var fontSize = layout.fontSize;

    var safePadX = Math.round(width * SAFE_MARGIN_RATIO);
    var safePadY = Math.round(height * SAFE_MARGIN_RATIO);
    var paddingX = Math.max(12, Math.round(fontSize * 0.62));
    var paddingY = Math.max(8, Math.round(fontSize * 0.42));

    // Подложка может быть чуть шире текста, но всегда остаётся внутри кадра.
    var panelMaxWidth = width - 2 * Math.max(4, safePadX - paddingX);
    var panelMaxHeight = height - 2 * Math.max(4, safePadY - paddingY);
    var panelWidth = Math.min(panelMaxWidth, layout.maxLineWidth + paddingX * 2);
    var panelHeight = Math.min(panelMaxHeight, layout.totalHeight + paddingY * 2);
    var panelX = (width - panelWidth) / 2;
    var panelY = (height - panelHeight) / 2;
    var radius = Math.min(28, Math.max(10, fontSize * 0.5), panelWidth / 2, panelHeight / 2);

    context.save();
    context.globalAlpha = alpha;

    // Полупрозрачная подложка с мягкой тенью — залог читаемости на любом фоне.
    context.save();
    context.shadowColor = palette.shadow;
    context.shadowBlur = Math.max(18, fontSize * 0.85);
    context.shadowOffsetY = Math.max(4, fontSize * 0.16);
    context.fillStyle = palette.panel;
    roundedRectPath(context, panelX, panelY, panelWidth, panelHeight, radius);
    context.fill();
    context.restore();

    // Тонкая обводка подложки.
    var lineWidth = Math.max(1, Math.round(Math.min(width, height) * 0.0015));
    context.lineWidth = lineWidth;
    context.strokeStyle = palette.panelStroke;
    roundedRectPath(
      context,
      panelX + lineWidth / 2,
      panelY + lineWidth / 2,
      panelWidth - lineWidth,
      panelHeight - lineWidth,
      Math.max(0, radius - lineWidth / 2)
    );
    context.stroke();

    // Текст: по центру, с межстрочным интервалом 1.25 и поддержкой абзацев.
    context.fillStyle = palette.color;
    context.font = fontString(fontSize);
    context.textAlign = 'center';
    context.textBaseline = 'middle';

    if (!layout.fits) {
      // Аварийный случай (текст не помещается даже минимальным кеглем):
      // обрезаем отрисовку по подложке, чтобы не выходить за пределы кадра.
      roundedRectPath(context, panelX, panelY, panelWidth, panelHeight, radius);
      context.clip();
    }

    var centerX = width / 2;
    var cursorY = (height - layout.totalHeight) / 2;

    for (var blockIndex = 0; blockIndex < layout.blocks.length; blockIndex += 1) {
      var lines = layout.blocks[blockIndex];
      for (var lineIndex = 0; lineIndex < lines.length; lineIndex += 1) {
        var line = lines[lineIndex];
        if (line) {
          context.fillText(line, centerX, cursorY + layout.lineHeight / 2);
        }
        cursorY += layout.lineHeight;
      }
      if (blockIndex < layout.blocks.length - 1) {
        cursorY += layout.paragraphGap;
      }
    }

    context.restore();
  }

  function drawTimerBar(context, width, height, progress, palette) {
    var value = clamp(progress, 0, 1);
    var barHeight = Math.max(6, Math.round(height * 0.008));

    context.fillStyle = palette.timerTrack;
    context.fillRect(0, height - barHeight, width, barHeight);

    if (value > 0) {
      context.fillStyle = palette.timerFill;
      context.fillRect(0, height - barHeight, width * value, barHeight);
    }
  }

  // Единый рендер для превью, записи и PNG-кадра: время в секундах от старта,
  // progress — доля заполнения полосы-таймера от 0 до 1.
  function renderScene(context, config, timeSec, progress) {
    drawBackground(context, config, config.width, config.height);

    var text = config.text;
    var layout = text.trim() ? getLayout(context, config.width, config.height, text) : null;
    var palette = getPalette(resolveLuminance(config));

    if (layout) {
      var alpha = 1;
      if (config.fadeIn) {
        var p = clamp(timeSec / FADE_IN_SECONDS, 0, 1);
        alpha = p * p * (3 - 2 * p); // smoothstep: плавное появление за 0,5 секунды
      }
      if (alpha > 0.001) {
        drawTextBlock(context, config, layout, palette, alpha);
      }
    }

    if (config.showTimer) {
      drawTimerBar(context, config.width, config.height, progress, palette);
    }
  }

  function getRenderConfig() {
    var aspect = getAspect();
    return {
      text: els.text.value,
      width: aspect.width,
      height: aspect.height,
      duration: isDurationValid(state.duration) ? state.duration : null,
      formatKind: state.formatKind,
      theme: THEMES[state.themeId] || THEMES.dark,
      image: state.image ? { element: state.image.element, luminance: state.image.luminance } : null,
      showTimer: Boolean(state.showTimer),
      fadeIn: Boolean(state.fadeIn)
    };
  }

  /* ========================================================================
     Превью в реальном времени
     ======================================================================== */

  function previewNeedsAnimation() {
    return state.showTimer || state.fadeIn;
  }

  function getPreviewDuration() {
    return isDurationValid(state.duration) ? state.duration : state.lastValidDuration;
  }

  function cancelPreviewLoop() {
    if (previewRafId !== null) {
      cancelAnimationFrame(previewRafId);
      previewRafId = null;
    }
  }

  function drawPreviewFrame(now) {
    if (!ctx || recording || document.hidden) return;
    var config = getRenderConfig();
    var duration = getPreviewDuration();
    var elapsed = (Math.max(0, now - previewEpoch) / 1000) % duration;
    renderScene(ctx, config, elapsed, elapsed / duration);
  }

  function previewTick(now) {
    previewRafId = null;
    // Скрытая вкладка или превью вне экрана — цикл не крутим.
    if (recording || document.hidden || !previewStageVisible) return;

    if (!previewNeedsAnimation()) {
      drawPreviewFrame(now);
      return;
    }

    var interval = 1000 / PREVIEW_FPS;
    if (previewLastPaint === 0 || now - previewLastPaint >= interval - 1) {
      previewLastPaint = now;
      drawPreviewFrame(now);
    }
    previewRafId = requestAnimationFrame(previewTick);
  }

  // Запускает или останавливает цикл превью в зависимости от галочек,
  // видимости вкладки и положения блока превью во вьюпорте.
  function schedulePreview(drawNow) {
    if (!ctx) return;
    if (recording || document.hidden) {
      cancelPreviewLoop();
      return;
    }

    if (!previewNeedsAnimation()) {
      cancelPreviewLoop();
      if (drawNow) drawPreviewFrame(performance.now());
      return;
    }

    if (!previewStageVisible) {
      cancelPreviewLoop();
      return;
    }

    if (previewRafId === null) {
      previewEpoch = performance.now();
      previewLastPaint = 0;
      previewRafId = requestAnimationFrame(previewTick);
      return;
    }

    if (drawNow) {
      previewLastPaint = performance.now();
      drawPreviewFrame(performance.now());
    }
  }

  // Глобальная реакция на скрытие вкладки: превью замирает, при возврате — оживает.
  // Аварийная остановка самой записи живёт в отдельном обработчике сессии.
  function handleDocumentVisibilityChange() {
    if (document.hidden) {
      cancelPreviewLoop();
    } else {
      schedulePreview(true);
    }
  }

  // Вписывает обёртку canvas в контейнер превью с учётом пропорций кадра.
  function fitPreviewBox() {
    var stage = els.previewStage;
    if (!stage || stage.clientWidth <= 0) return;

    var aspect = getAspect();
    var styles = window.getComputedStyle(stage);
    var paddingX = (parseFloat(styles.paddingLeft) || 0) + (parseFloat(styles.paddingRight) || 0);
    var availableWidth = Math.max(120, stage.clientWidth - paddingX);
    var maxHeight = Math.max(220, Math.min(window.innerHeight * 0.5, 580));
    var ratio = aspect.width / aspect.height;

    var width = availableWidth;
    var height = width / ratio;
    if (height > maxHeight) {
      height = maxHeight;
      width = height * ratio;
    }

    els.canvasWrap.style.width = Math.round(width) + 'px';
    els.canvasWrap.style.height = Math.round(height) + 'px';
    lastMeasuredStageWidth = stage.clientWidth;
  }

  function applyAspectToCanvas() {
    var aspect = getAspect();
    if (els.canvas.width !== aspect.width) els.canvas.width = aspect.width;
    if (els.canvas.height !== aspect.height) els.canvas.height = aspect.height;

    // После смены размеров canvas контекст сбрасывается — сбрасываем и кэш раскладки.
    layoutCache.key = '';
    layoutCache.layout = null;
  }

  /* ========================================================================
     Интерфейс: текст, длительность, форматы
     ======================================================================== */

  function hideProgressPanel() {
    els.progressPanel.hidden = true;
    els.recBadge.hidden = true;
    els.cancelRecordBtn.hidden = true;
    els.cancelRecordBtn.disabled = false;
    els.progressFill.style.width = '0%';
    els.progressTrack.setAttribute('aria-valuenow', '0');
    els.progressPercent.textContent = '0%';
    els.progressRemaining.textContent = '';
  }

  function cancelTextDebounce() {
    if (textDebounceTimer !== null) {
      window.clearTimeout(textDebounceTimer);
      textDebounceTimer = null;
    }
  }

  // Счётчик символов обновляется сразу при вводе, не дожидаясь дебаунса раскладки.
  function updateCharCount() {
    var chars = countCharacters(els.text.value);
    var label = chars + ' ' + plural(chars, 'символ', 'символа', 'символов');
    if (label !== lastCharCountText) {
      els.charCount.textContent = label;
      lastCharCountText = label;
    }
  }

  function handleSettingsChanged() {
    // Любое изменение настроек отменяет отложенный пересчёт текста и обновляет всё сразу.
    cancelTextDebounce();
    // Во время записи настройки заблокированы, а превью не должно перерисовываться.
    if (recording) return;
    hideProgressPanel();
    // Статус прошлой записи («Готово!», отмена, ошибка) к новым настройкам не относится.
    setRecordStatus('', '');
    refreshView();
  }

  function handleTextInput() {
    if (recording) return;

    if (state.templateId !== 'custom') {
      var currentTemplate = getTemplate(state.templateId);
      if (els.text.value !== currentTemplate.text) {
        state.templateId = 'custom';
        els.templateRadios.forEach(function (radio) {
          radio.checked = radio.value === 'custom';
        });
      }
    }

    updateCharCount();

    var text = els.text.value;
    cancelTextDebounce();

    if (!text.trim() || isTextOverLimit(text)) {
      // Пустой или сверхдлинный текст не требует раскладки — обновляем состояние сразу.
      handleSettingsChanged();
      return;
    }

    // Раскладку, предупреждения и превью пересчитываем после короткой паузы ввода.
    textDebounceTimer = window.setTimeout(function () {
      textDebounceTimer = null;
      handleSettingsChanged();
    }, TEXT_INPUT_DEBOUNCE_MS);
  }

  function selectTemplate(templateId, focusEditor) {
    var template = getTemplate(templateId);
    state.templateId = template.id;
    els.text.value = template.text;
    els.templateRadios.forEach(function (radio) {
      radio.checked = radio.value === template.id;
    });
    if (focusEditor) els.text.focus();
    handleSettingsChanged();
  }

  function syncDurationPresets() {
    els.durationButtons.forEach(function (button) {
      var active = Number(button.dataset.duration) === state.duration;
      button.setAttribute('aria-pressed', active ? 'true' : 'false');
    });
  }

  function setDurationError(message) {
    els.durationError.textContent = message;
    els.durationError.hidden = !message;
    if (message) els.durationCustom.setAttribute('aria-invalid', 'true');
    else els.durationCustom.removeAttribute('aria-invalid');
  }

  function setDuration(value) {
    if (!isDurationValid(value)) return;
    state.duration = value;
    state.lastValidDuration = value;
    els.durationCustom.value = String(value);
    setDurationError('');
    syncDurationPresets();
    previewEpoch = performance.now();
    handleSettingsChanged();
  }

  function handleCustomDurationInput() {
    var raw = els.durationCustom.value.trim();
    var value = raw === '' ? NaN : Number(raw);

    if (!isDurationValid(value)) {
      state.duration = null;
      setDurationError('Допустимо целое число от 1 до 300 секунд.');
      syncDurationPresets();
      handleSettingsChanged();
      return;
    }

    state.duration = value;
    state.lastValidDuration = value;
    setDurationError('');
    syncDurationPresets();
    previewEpoch = performance.now();
    handleSettingsChanged();
  }

  function handleCustomDurationChange() {
    if (isDurationValid(state.duration)) {
      els.durationCustom.value = String(state.duration);
      return;
    }

    var raw = els.durationCustom.value.trim();
    var numeric = raw === '' ? NaN : Number(raw);
    if (isFinite(numeric)) {
      setDuration(clamp(Math.round(numeric), MIN_DURATION, MAX_DURATION));
    } else {
      setDuration(state.lastValidDuration);
    }
  }

  function handleAspectChange(value) {
    if (recording) return;
    var aspect = null;
    for (var i = 0; i < ASPECTS.length; i += 1) {
      if (ASPECTS[i].id === value) aspect = ASPECTS[i];
    }
    if (!aspect) return;

    state.aspectId = aspect.id;
    applyAspectToCanvas();

    // Видимая область картинки зависит от пропорций кадра — пересчитываем яркость.
    if (state.image) {
      state.image.luminance = computeImageLuminance(state.image.element, aspect.width, aspect.height);
    }

    fitPreviewBox();
    handleSettingsChanged();
  }

  function setFormatMessage(message) {
    els.formatMessage.textContent = message;
    els.formatMessage.hidden = !message;
  }

  function pickMimeType(kind) {
    var candidates = FORMATS[kind].mimeCandidates;
    for (var i = 0; i < candidates.length; i += 1) {
      try {
        if (window.MediaRecorder.isTypeSupported(candidates[i])) return candidates[i];
      } catch (error) {
        // Некорректный mimeType для этого браузера — пробуем следующий.
      }
    }
    return null;
  }

  function detectCapabilities() {
    var hasRecorder = typeof window.MediaRecorder === 'function';
    var hasCapture = typeof HTMLCanvasElement !== 'undefined' &&
      typeof HTMLCanvasElement.prototype.captureStream === 'function';

    capabilities.canRecord = hasRecorder && hasCapture;
    capabilities.mimeTypes = { webm: null, mp4: null };

    if (!capabilities.canRecord) return;

    Object.keys(FORMATS).forEach(function (kind) {
      capabilities.mimeTypes[kind] = pickMimeType(kind);
    });
  }

  function initFormatOptions() {
    detectCapabilities();

    els.formatRadios.forEach(function (radio) {
      var kind = radio.value;
      var supported = Boolean(capabilities.mimeTypes[kind]);
      radio.disabled = !supported;

      var card = radio.closest('.format-card');
      var warning = card ? card.querySelector('[data-unsupported]') : null;
      if (card) {
        card.classList.toggle('is-disabled', !supported);
        if (supported) card.removeAttribute('title');
        else card.setAttribute('title', 'не поддерживается этим браузером');
      }
      if (warning) warning.hidden = supported;
    });

    // По умолчанию WebM; если он недоступен, выбираем MP4; если нет ни одного — снимаем выбор.
    var chosen = null;
    if (capabilities.mimeTypes.webm) chosen = 'webm';
    else if (capabilities.mimeTypes.mp4) chosen = 'mp4';
    state.formatKind = chosen;

    els.formatRadios.forEach(function (radio) {
      radio.checked = radio.value === chosen;
    });

    if (!capabilities.canRecord) {
      setFormatMessage('Запись видео не поддерживается этим браузером: браузер не умеет захватывать canvas. Превью, PNG-кадр и копирование текста продолжают работать.');
    } else if (!chosen) {
      setFormatMessage('Ни WebM, ни MP4 не поддерживаются этим браузером. Превью, PNG-кадр и копирование текста продолжают работать.');
    } else {
      setFormatMessage('');
    }
  }

  function refreshView() {
    if (!ctx) return;

    var aspect = getAspect();
    var text = els.text.value;
    var trimmed = text.trim();
    var chars = countCharacters(text);
    var overLimit = isTextOverLimit(text);
    // Сверхдлинный текст (в обход maxlength) не раскладываем: сразу ошибка лимита.
    var layout = (trimmed && !overLimit) ? getLayout(ctx, aspect.width, aspect.height, text) : null;
    var textReady = Boolean(trimmed && !overLimit && layout && layout.fits);
    var durationValid = isDurationValid(state.duration);
    var formatReady = isFormatReady();
    var isRecording = Boolean(recording);

    // На время записи настройки заблокированы; после завершения — снова доступны.
    els.controlsFieldset.disabled = isRecording;

    // Счётчик символов (кэшируется) и параметры шрифта.
    updateCharCount();
    els.fitInfo.textContent = layout
      ? 'Шрифт ' + layout.fontSize + ' px · ' + layout.lineCount + ' ' + plural(layout.lineCount, 'строка', 'строки', 'строк')
      : 'Шрифт: —';

    // Предупреждения по тексту.
    var textTone = '';
    var textNotice = '';
    if (!trimmed) {
      textTone = 'warning';
      textNotice = 'Текст пустой — добавьте дисклеймер, чтобы скачать видео и PNG-кадр.';
    } else if (overLimit) {
      textTone = 'error';
      textNotice = 'Текст длиннее жёсткого лимита (максимум 2000 символов; составные эмодзи могут занимать несколько позиций) — сократите его.';
    } else if (layout && !layout.fits) {
      textTone = 'error';
      textNotice = 'Текст слишком длинный и не помещается в кадр даже при минимальном шрифте — сократите его.';
    } else if (layout && layout.lineCount > MAX_LINES) {
      textTone = 'warning';
      if (chars > MAX_RECOMMENDED_CHARS) {
        textNotice = 'Текст очень длинный: ' + chars + ' ' + plural(chars, 'символ', 'символа', 'символов') +
          '. Он помещается в кадр, но занимает ' + layout.lineCount + ' ' + plural(layout.lineCount, 'строка', 'строки', 'строк') +
          ' — лучше сократить до 600 символов.';
      } else {
        textNotice = 'Текст занимает ' + layout.lineCount + ' ' + plural(layout.lineCount, 'строка', 'строки', 'строк') +
          ' — это больше рекомендуемых 8 строк. Сократите текст или уберите лишние переносы.';
      }
    } else if (chars > MAX_RECOMMENDED_CHARS) {
      textTone = 'warning';
      textNotice = 'Текст длинный: ' + chars + ' ' + plural(chars, 'символ', 'символа', 'символов') +
        '. Он поместится в кадр, но шрифт будет мелким (' + layout.fontSize + ' px) — лучше сократить до 600 символов.';
    }

    // Не перезаписываем текстовый узел, если сообщение и его тон не изменились.
    if (textNotice !== lastTextNotice || textTone !== lastTextTone) {
      els.textMessage.textContent = textNotice;
      els.textMessage.className = 'field-message' + (textTone ? ' is-' + textTone : '');
      lastTextNotice = textNotice;
      lastTextTone = textTone;
    }

    // Метаданные кадра и будущее имя файла.
    els.frameMeta.textContent = aspect.label + ' · ' + aspect.width + '×' + aspect.height;

    if (durationValid && formatReady) {
      els.fileNameHint.textContent = 'disclaimer-' + state.duration + 's-' + aspect.id + '.' + FORMATS[state.formatKind].ext;
    } else {
      els.fileNameHint.textContent = '—';
    }

    // Кнопка скачивания видео. Причина блокировки дублируется в title и связывается
    // с видимым сообщением через aria-describedby.
    var videoBlockReason = '';
    var videoReasonId = '';
    if (!textReady) {
      videoBlockReason = trimmed ? 'Исправьте текст дисклеймера.' : 'Сначала введите текст дисклеймера.';
      videoReasonId = 'textMessage';
    } else if (!durationValid) {
      videoBlockReason = 'Укажите длительность от 1 до 300 секунд.';
      videoReasonId = 'durationError';
    } else if (!capabilities.canRecord) {
      videoBlockReason = 'Запись видео не поддерживается этим браузером.';
      videoReasonId = 'formatMessage';
    } else if (!formatReady) {
      videoBlockReason = 'Выбранный формат видео не поддерживается этим браузером.';
      videoReasonId = 'formatMessage';
    }

    els.downloadBtn.disabled = isRecording || Boolean(videoBlockReason);
    els.downloadBtn.title = isRecording ? '' : videoBlockReason;
    setButtonDescription(els.downloadBtn, isRecording ? 'recordStatus' : videoReasonId);
    els.downloadBtnLabel.textContent = isRecording
      ? 'Идёт запись…'
      : (durationValid ? 'Скачать видео — ' + state.duration + ' сек' : 'Скачать видео');

    // Кнопка PNG-кадра.
    var pngBlockReason = !textReady ? (trimmed ? 'Исправьте текст дисклеймера.' : 'Сначала введите текст дисклеймера.') : '';
    els.pngBtn.disabled = isRecording || Boolean(pngBlockReason);
    els.pngBtn.title = isRecording ? '' : pngBlockReason;
    setButtonDescription(els.pngBtn, isRecording ? 'recordStatus' : (pngBlockReason ? 'textMessage' : ''));

    // Кнопка копирования текста (копировать можно и слишком длинный текст — это не рендер).
    els.copyBtn.disabled = isRecording || !trimmed;
    els.copyBtn.title = isRecording ? '' : (!trimmed ? 'Сначала введите текст дисклеймера.' : '');
    setButtonDescription(els.copyBtn, isRecording ? 'recordStatus' : (!trimmed ? 'textMessage' : ''));

    // Пояснение про реальное время записи.
    var noteDuration = durationValid ? state.duration : state.lastValidDuration;
    els.recordingNote.textContent = 'Видео записывается в реальном времени: ' + noteDuration + ' сек ролика = ' +
      noteDuration + ' сек ожидания. Не скрывайте вкладку, не сворачивайте окно и не переключайтесь в другое приложение — запись прервётся.';

    schedulePreview(true);
  }

  /* ========================================================================
     Своя картинка-фон
     ======================================================================== */

  // Средняя яркость видимой (обрезанной под формат кадра) области картинки.
  function computeImageLuminance(image, targetWidth, targetHeight) {
    try {
      var size = 32;
      var sample = document.createElement('canvas');
      sample.width = size;
      sample.height = size;
      var sampleContext = sample.getContext('2d', { willReadFrequently: true }) || sample.getContext('2d');
      if (!sampleContext) return null;

      var imageWidth = image.naturalWidth || image.width;
      var imageHeight = image.naturalHeight || image.height;
      if (!imageWidth || !imageHeight) return null;

      var targetRatio = targetWidth / targetHeight;
      var imageRatio = imageWidth / imageHeight;
      var sourceX = 0;
      var sourceY = 0;
      var sourceWidth = imageWidth;
      var sourceHeight = imageHeight;

      if (imageRatio > targetRatio) {
        sourceWidth = imageHeight * targetRatio;
        sourceX = (imageWidth - sourceWidth) / 2;
      } else if (imageRatio < targetRatio) {
        sourceHeight = imageWidth / targetRatio;
        sourceY = (imageHeight - sourceHeight) / 2;
      }

      sampleContext.drawImage(image, sourceX, sourceY, sourceWidth, sourceHeight, 0, 0, size, size);
      var pixels = sampleContext.getImageData(0, 0, size, size).data;

      var weighted = 0;
      var weightSum = 0;
      for (var i = 0; i < pixels.length; i += 4) {
        var alpha = pixels[i + 3] / 255;
        if (alpha <= 0) continue;
        weighted += relativeLuminance([pixels[i], pixels[i + 1], pixels[i + 2]]) * alpha;
        weightSum += alpha;
      }
      return weightSum > 0 ? weighted / weightSum : null;
    } catch (error) {
      // Например, если браузер запретил чтение пикселей: просто используем тему.
      return null;
    }
  }

  // Единая загрузка картинки: и из input, и из drag-and-drop.
  function loadImageFile(file) {
    var input = els.bgImage;
    // Сразу помечаем все прошлые загрузки устаревшими, чтобы они не перетёрли свежий статус.
    var token = ++imageLoadToken;

    if (!file) return;

    if (!isAllowedImageType(file.type)) {
      input.value = '';
      setImageError('Это не изображение. Выберите файл JPG, PNG, WebP или GIF.');
      return;
    }

    if (file.size > MAX_IMAGE_BYTES) {
      input.value = '';
      setImageError('Файл больше 25 МБ — выберите картинку поменьше.');
      return;
    }

    var objectUrl;
    try {
      objectUrl = URL.createObjectURL(file);
    } catch (error) {
      input.value = '';
      setImageError('Не удалось подготовить картинку. Попробуйте другой файл.');
      return;
    }

    // Сбрасываем input сразу: тот же самый файл можно выбрать повторно, change сработает снова.
    input.value = '';
    setImageStatus('Загружаем картинку…', '');

    var image = new Image();
    var objectUrlReleased = false;

    function releaseObjectUrl() {
      if (objectUrlReleased) return;
      objectUrlReleased = true;
      URL.revokeObjectURL(objectUrl);
    }

    image.onload = function () {
      if (token !== imageLoadToken) {
        releaseObjectUrl();
        return;
      }

      var width = image.naturalWidth || image.width;
      var height = image.naturalHeight || image.height;
      if (!width || !height) {
        releaseObjectUrl();
        setImageError('Не удалось открыть изображение. Выберите другой файл.');
        return;
      }

      var pixelCount = width * height;
      if (pixelCount > MAX_IMAGE_PIXELS) {
        releaseObjectUrl();
        setImageError(
          'Картинка слишком большая: ' + width + '×' + height + ' (' + formatMegapixels(pixelCount) +
          ' Мп). Максимум — 40 Мп. Выберите изображение поменьше.'
        );
        return;
      }

      var aspect = getAspect();
      state.image = {
        element: image,
        name: file.name,
        luminance: computeImageLuminance(image, aspect.width, aspect.height)
      };
      releaseObjectUrl();
      els.removeImageBtn.hidden = false;
      setImageStatus('Фон: ' + file.name, 'ok');
      handleSettingsChanged();
    };

    image.onerror = function () {
      releaseObjectUrl();
      if (token !== imageLoadToken) return;
      setImageError('Не удалось открыть изображение. Выберите другой файл.');
    };

    image.src = objectUrl;
  }

  function handleImageSelect() {
    var file = els.bgImage.files && els.bgImage.files[0];
    if (file) loadImageFile(file);
  }

  function handleImageDragOver(event) {
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
    if (!recording && !els.controlsFieldset.disabled) {
      els.fileDrop.classList.add('is-dragover');
    }
  }

  function handleImageDragLeave(event) {
    if (event.relatedTarget && els.fileDrop.contains(event.relatedTarget)) return;
    els.fileDrop.classList.remove('is-dragover');
  }

  function handleImageDrop(event) {
    event.preventDefault();
    els.fileDrop.classList.remove('is-dragover');
    if (recording || els.controlsFieldset.disabled) return;
    var files = event.dataTransfer && event.dataTransfer.files;
    if (files && files.length) loadImageFile(files[0]);
  }

  function isFileDrag(event) {
    var types = event.dataTransfer && event.dataTransfer.types;
    if (!types) return false;
    for (var i = 0; i < types.length; i += 1) {
      if (types[i] === 'Files') return true;
    }
    return false;
  }

  // Бросок файла мимо зоны загрузки не должен открывать файл в браузере и терять
  // введённый текст. Перетаскивание обычного текста не трогаем — оно работает в textarea.
  function handleDocumentDragOver(event) {
    if (els.fileDrop.contains(event.target)) return;
    if (isFileDrag(event)) {
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = 'none';
    }
    els.fileDrop.classList.remove('is-dragover');
  }

  function handleDocumentDrop(event) {
    if (els.fileDrop.contains(event.target)) return;
    if (isFileDrag(event)) event.preventDefault();
    els.fileDrop.classList.remove('is-dragover');
  }

  function removeImage() {
    if (recording) return;
    imageLoadToken += 1;
    state.image = null;
    els.bgImage.value = '';
    els.removeImageBtn.hidden = true;
    setImageStatus('Используется тема оформления.', '');
    handleSettingsChanged();
  }

  /* ========================================================================
     PNG-кадр и копирование текста
     ======================================================================== */

  function triggerDownload(url, fileName) {
    var link = document.createElement('a');
    link.href = url;
    link.download = fileName;
    link.rel = 'noopener';
    link.style.display = 'none';
    document.body.appendChild(link);
    link.click();
    link.remove();
  }

  function downloadPng() {
    if (recording || !ctx) return;

    var aspect = getAspect();
    var text = els.text.value;
    var trimmed = text.trim();
    var overLimit = isTextOverLimit(text);
    var layout = (trimmed && !overLimit) ? getLayout(ctx, aspect.width, aspect.height, text) : null;

    if (!trimmed || overLimit || !layout || !layout.fits) {
      setUtilityStatus('Сначала исправьте текст дисклеймера.', 'error');
      return;
    }

    var config = getRenderConfig();
    var offscreen = document.createElement('canvas');
    offscreen.width = config.width;
    offscreen.height = config.height;
    var offscreenContext = offscreen.getContext('2d', { alpha: false }) || offscreen.getContext('2d');
    if (!offscreenContext) {
      setUtilityStatus('Не удалось подготовить PNG-кадр в этом браузере.', 'error');
      return;
    }

    // Для PNG берём финальный кадр: текст полностью виден, полоса-таймер заполнена.
    var finalTime = config.duration || state.lastValidDuration;
    renderScene(offscreenContext, config, finalTime, 1);

    var fileName = 'disclaimer-frame-' + aspect.id + '.png';

    try {
      offscreen.toBlob(function (blob) {
        if (!blob) {
          setUtilityStatus('Не удалось сформировать PNG-кадр.', 'error');
          return;
        }
        var url = URL.createObjectURL(blob);
        triggerDownload(url, fileName);
        window.setTimeout(function () {
          URL.revokeObjectURL(url);
        }, REVOKE_DELAY_MS);
        setUtilityStatus('PNG-кадр сохранён: ' + fileName, 'ok');
      }, 'image/png');
    } catch (error) {
      setUtilityStatus('Не удалось сформировать PNG-кадр: ' + getErrorMessage(error) + '.', 'error');
    }
  }

  function copyText() {
    if (recording) return;

    var text = els.text.value;
    if (!text.trim()) {
      setUtilityStatus('Сначала введите текст дисклеймера.', 'error');
      return;
    }

    function fallbackCopy() {
      var helper = document.createElement('textarea');
      helper.value = text;
      helper.setAttribute('readonly', '');
      helper.style.position = 'fixed';
      helper.style.top = '-1000px';
      helper.style.left = '-1000px';
      helper.style.opacity = '0';
      document.body.appendChild(helper);
      helper.focus();
      helper.select();

      var copied = false;
      try {
        copied = document.execCommand('copy');
      } catch (error) {
        copied = false;
      }
      helper.remove();
      els.copyBtn.focus();

      setUtilityStatus(
        copied ? 'Текст скопирован в буфер обмена.' : 'Не удалось скопировать автоматически. Выделите текст в поле и скопируйте вручную.',
        copied ? 'ok' : 'error'
      );
    }

    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function' && window.isSecureContext) {
      navigator.clipboard.writeText(text).then(function () {
        setUtilityStatus('Текст скопирован в буфер обмена.', 'ok');
      }).catch(function () {
        fallbackCopy();
      });
    } else {
      fallbackCopy();
    }
  }

  /* ========================================================================
     Запись видео
     ======================================================================== */

  function stopStream(stream) {
    if (!stream) return;
    try {
      stream.getTracks().forEach(function (track) {
        try {
          track.stop();
        } catch (error) {
          // Поток уже остановлен.
        }
      });
    } catch (error) {
      // Поток уже недоступен.
    }
  }

  // Обновляет прогресс, не трогая DOM, если текст/процент не изменились.
  function updateRecordingProgress(session, progress, elapsedMs) {
    var value = clamp(progress, 0, 1);
    var percent = Math.min(100, Math.floor(value * 100 + 0.000001));
    var remaining = Math.max(0, Math.ceil(session.duration - elapsedMs / 1000));
    var ui = session.ui;

    var widthText = (value * 100).toFixed(2) + '%';
    if (ui.width !== widthText) {
      els.progressFill.style.width = widthText;
      ui.width = widthText;
    }

    if (ui.percent !== percent) {
      els.progressTrack.setAttribute('aria-valuenow', String(percent));
      els.progressPercent.textContent = percent + '%';
      ui.percent = percent;
    }

    var remainingText = remaining > 0 ? 'Осталось ' + remaining + ' сек' : 'Завершаем…';
    if (ui.remaining !== remainingText) {
      els.progressRemaining.textContent = remainingText;
      ui.remaining = remainingText;
    }

    var clockText = formatClock(Math.min(session.duration, elapsedMs / 1000));
    if (ui.clock !== clockText) {
      els.recBadgeTime.textContent = clockText;
      ui.clock = clockText;
    }
  }

  function showRecordingUi(session) {
    els.controlsFieldset.disabled = true;
    els.downloadBtn.disabled = true;
    els.pngBtn.disabled = true;
    els.copyBtn.disabled = true;
    els.downloadBtn.title = '';
    els.pngBtn.title = '';
    els.copyBtn.title = '';
    els.downloadBtnLabel.textContent = 'Идёт запись…';
    setButtonDescription(els.downloadBtn, 'recordStatus');
    setButtonDescription(els.pngBtn, 'recordStatus');
    setButtonDescription(els.copyBtn, 'recordStatus');

    els.recBadge.hidden = false;
    els.progressPanel.hidden = false;
    els.cancelRecordBtn.hidden = false;
    els.cancelRecordBtn.disabled = false;

    session.ui = { width: null, percent: null, remaining: null, clock: null };
    updateRecordingProgress(session, 0, 0);

    setUtilityStatus('', '');
  }

  // Снимает таймеры, rAF и подписку на visibilitychange (ровно один раз).
  function clearSessionTimers(session) {
    if (session.stopTimer !== null) {
      window.clearTimeout(session.stopTimer);
      session.stopTimer = null;
    }
    if (session.watchdogTimer !== null) {
      window.clearTimeout(session.watchdogTimer);
      session.watchdogTimer = null;
    }
    if (session.rafId !== null) {
      cancelAnimationFrame(session.rafId);
      session.rafId = null;
    }
    detachRecordingVisibilityGuard(session);
  }

  function detachRecordingVisibilityGuard(session) {
    if (session.visibilityHandler) {
      document.removeEventListener('visibilitychange', session.visibilityHandler);
      session.visibilityHandler = null;
    }
  }

  // Если вкладку скрыли или окно свернули во время записи — аварийно завершаем её,
  // чтобы не сохранить битый ролик. Подписка снимается в clearSessionTimers().
  function attachRecordingVisibilityGuard(session) {
    session.visibilityHandler = function () {
      if (!document.hidden) return;
      if (recording !== session || session.stopping || session.failed || session.handled) return;
      failRecording(session, HIDDEN_RECORDING_MESSAGE, 'warning');
    };
    document.addEventListener('visibilitychange', session.visibilityHandler);
  }

  // Кадры записи считаем от performance.now(), чтобы длительность совпадала с таймером.
  // Рисуем не чаще VIDEO_FPS, а на дедлайне сразу останавливаем запись из этого же тика.
  function recordingTick(session) {
    if (recording !== session || session.stopping || session.failed) return;
    session.rafId = null;

    var now = performance.now();
    var elapsedMs = clamp(now - session.startTime, 0, session.durationMs);
    var progress = session.durationMs > 0 ? elapsedMs / session.durationMs : 1;

    if (progress >= 1) {
      // Дедлайн достигнут: финальный кадр и немедленная остановка, не дожидаясь setTimeout.
      renderScene(ctx, session.config, session.durationMs / 1000, 1);
      updateRecordingProgress(session, 1, session.durationMs);
      session.finalDrawn = true;
      stopRecording(session);
      return;
    }

    // Гейт по времени кадра: rAF может идти на 60–144 Гц, а поток — 30 fps.
    if (session.lastFrameTime === null || now - session.lastFrameTime >= RECORD_FRAME_INTERVAL_MS - 1) {
      session.lastFrameTime = now;
      renderScene(ctx, session.config, elapsedMs / 1000, progress);
      updateRecordingProgress(session, progress, elapsedMs);
    }

    session.rafId = requestAnimationFrame(function () {
      recordingTick(session);
    });
  }

  // Аварийное завершение без скачивания: ошибка, отмена пользователем или скрытие вкладки.
  function failRecording(session, message, tone) {
    if (!session || session.failed || session.handled) return;
    session.failed = true;

    clearSessionTimers(session);
    stopStream(session.stream);
    session.chunks.length = 0;

    try {
      if (session.recorder && session.recorder.state !== 'inactive') session.recorder.stop();
    } catch (error) {
      // Запись уже остановлена — ничего страшного.
    }

    if (recording === session) recording = null;

    hideProgressPanel();
    refreshView();
    setRecordStatus(message, tone || 'error');
  }

  // Отмена пользователем: тот же аварийный путь, но с нейтральным сообщением.
  function cancelRecording() {
    var session = recording;
    if (!session || session.failed || session.handled) return;
    failRecording(session, CANCEL_RECORDING_MESSAGE, 'warning');
  }

  function stopRecording(session) {
    if (recording !== session || session.stopping || session.failed) return;
    session.stopping = true;

    if (session.stopTimer !== null) {
      window.clearTimeout(session.stopTimer);
      session.stopTimer = null;
    }
    if (session.rafId !== null) {
      cancelAnimationFrame(session.rafId);
      session.rafId = null;
    }

    // Последний кадр: полоса заполнена, текст полностью проявился.
    if (!session.finalDrawn) {
      renderScene(ctx, session.config, session.durationMs / 1000, 1);
      session.finalDrawn = true;
    }
    updateRecordingProgress(session, 1, session.durationMs);

    // Страховка: если браузер не пришлёт onstop, интерфейс не останется заблокированным.
    session.watchdogTimer = window.setTimeout(function () {
      if (recording === session && !session.handled && !session.failed) {
        failRecording(session, 'Браузер не завершил запись вовремя. Попробуйте ещё раз или выберите другой формат.');
      }
    }, STOP_WATCHDOG_MS);

    try {
      if (session.recorder.state !== 'inactive') {
        session.recorder.stop();
      }
      // Если запись уже стала inactive, onstop должен прийти сам.
    } catch (error) {
      failRecording(session, 'Не удалось завершить запись: ' + getErrorMessage(error) + '.');
    }
  }

  function handleRecorderStop(session) {
    if (session.handled || session.failed) return;
    session.handled = true;

    clearSessionTimers(session);
    if (recording !== session) return;

    var blob = null;
    try {
      blob = new Blob(session.chunks, { type: session.mimeType });
    } catch (error) {
      blob = null;
    }

    // Отпускаем ссылки на части записи и останавливаем поток canvas.
    session.chunks.length = 0;
    stopStream(session.stream);
    recording = null;

    if (!blob || blob.size === 0) {
      hideProgressPanel();
      refreshView();
      setRecordStatus('Не удалось записать видео: браузер вернул пустой файл. Попробуйте ещё раз или выберите другой формат.', 'error');
      return;
    }

    var url = URL.createObjectURL(blob);
    try {
      triggerDownload(url, session.fileName);
    } catch (error) {
      URL.revokeObjectURL(url);
      hideProgressPanel();
      refreshView();
      setRecordStatus('Видео записалось, но браузер не смог начать скачивание. Попробуйте ещё раз.', 'error');
      return;
    }

    // Ссылку на blob освобождаем с задержкой, чтобы браузер успел начать скачивание.
    window.setTimeout(function () {
      URL.revokeObjectURL(url);
    }, REVOKE_DELAY_MS);

    els.progressPanel.hidden = false;
    els.progressFill.style.width = '100%';
    els.progressTrack.setAttribute('aria-valuenow', '100');
    els.progressPercent.textContent = '100%';
    els.progressRemaining.textContent = 'Готово';
    els.recBadge.hidden = true;
    els.cancelRecordBtn.hidden = true;
    els.cancelRecordBtn.disabled = false;

    refreshView();
    setRecordStatus('Готово! Файл ' + session.fileName + ' сохранён в загрузки.', 'success');
  }

  function startRecording() {
    if (recording || !ctx) return;

    if (document.hidden) {
      setRecordStatus('Вкладка скрыта — запись нельзя начинать. Вернитесь на вкладку и попробуйте снова.', 'warning');
      return;
    }

    var aspect = getAspect();
    var text = els.text.value;
    var trimmed = text.trim();
    var overLimit = isTextOverLimit(text);
    var layout = (trimmed && !overLimit) ? getLayout(ctx, aspect.width, aspect.height, text) : null;

    if (!trimmed) {
      setRecordStatus('Текст пустой — добавьте дисклеймер перед записью.', 'error');
      return;
    }
    if (overLimit) {
      setRecordStatus('Текст длиннее жёсткого лимита в 2000 символов — сократите его перед записью.', 'error');
      return;
    }
    if (!layout || !layout.fits) {
      setRecordStatus('Текст не помещается в кадр — сократите его перед записью.', 'error');
      return;
    }
    if (!isDurationValid(state.duration)) {
      setRecordStatus('Укажите целую длительность от 1 до 300 секунд.', 'error');
      return;
    }
    if (!capabilities.canRecord) {
      setRecordStatus('Запись видео не поддерживается этим браузером.', 'error');
      return;
    }
    if (!isFormatReady()) {
      setRecordStatus('Выбранный формат видео не поддерживается этим браузером. Выберите доступный формат.', 'error');
      return;
    }

    var duration = state.duration;
    var durationMs = duration * 1000;
    var formatKind = state.formatKind;
    var mimeType = capabilities.mimeTypes[formatKind];
    var fileName = 'disclaimer-' + duration + 's-' + aspect.id + '.' + FORMATS[formatKind].ext;

    // Снимок настроек: на время записи элементы управления блокируются,
    // но рендер всё равно использует неизменную копию конфигурации.
    var config = getRenderConfig();

    cancelPreviewLoop();

    var stream = null;
    var recorder = null;
    try {
      stream = els.canvas.captureStream(VIDEO_FPS);
      recorder = new window.MediaRecorder(stream, { mimeType: mimeType });
    } catch (error) {
      if (stream) stopStream(stream);
      setRecordStatus('Не удалось начать запись: ' + getErrorMessage(error) + '.', 'error');
      schedulePreview(true);
      return;
    }

    var session = {
      recorder: recorder,
      stream: stream,
      chunks: [],
      config: config,
      mimeType: mimeType,
      duration: duration,
      durationMs: durationMs,
      fileName: fileName,
      startTime: 0,
      deadline: 0,
      lastFrameTime: null,
      stopTimer: null,
      watchdogTimer: null,
      rafId: null,
      visibilityHandler: null,
      ui: null,
      stopping: false,
      failed: false,
      handled: false,
      finalDrawn: false
    };

    recording = session;
    showRecordingUi(session);

    recorder.ondataavailable = function (event) {
      if (event.data && event.data.size > 0) session.chunks.push(event.data);
    };

    recorder.onerror = function (event) {
      var details = '';
      if (event && event.error && event.error.message) details = ': ' + event.error.message;
      failRecording(session, 'Не удалось записать видео' + details + '. Попробуйте ещё раз или выберите другой формат.');
    };

    recorder.onstop = function () {
      handleRecorderStop(session);
    };

    // Первый кадр (t = 0) рисуем до старта записи, чтобы поток начался с него.
    renderScene(ctx, config, 0, 0);

    try {
      recorder.start(RECORD_TIMESLICE_MS);
    } catch (error) {
      failRecording(session, 'Не удалось начать запись: ' + getErrorMessage(error) + '.');
      return;
    }

    session.startTime = performance.now();
    session.deadline = session.startTime + durationMs;
    attachRecordingVisibilityGuard(session);
    session.rafId = requestAnimationFrame(function () {
      recordingTick(session);
    });

    // setTimeout — только страховка по абсолютному дедлайну; в обычном режиме
    // запись останавливает сам recordingTick, успевший нарисовать финальный кадр.
    var delay = Math.max(0, session.deadline - performance.now()) + STOP_TIMER_GRACE_MS;
    session.stopTimer = window.setTimeout(function () {
      stopRecording(session);
    }, delay);

    setRecordStatus(
      'Идёт запись: ' + duration + ' ' + plural(duration, 'секунда', 'секунды', 'секунд') +
      '. Не скрывайте вкладку, не сворачивайте окно и не переключайтесь в другое приложение.',
      'info'
    );
  }

  /* ========================================================================
     События и запуск
     ======================================================================== */

  function bindEvents() {
    els.templateRadios.forEach(function (radio) {
      radio.addEventListener('change', function (event) {
        if (!radio.checked) return;
        // При выборе с клавиатуры (event.detail === 0) фокус остаётся в радиогруппе,
        // чтобы стрелки продолжали переключать шаблоны. Из textarea фокус не забираем.
        var fromKeyboard = event.detail === 0;
        selectTemplate(radio.value, radio.value === 'custom' && !fromKeyboard);
      });
    });

    els.text.addEventListener('input', handleTextInput);

    els.durationButtons.forEach(function (button) {
      button.addEventListener('click', function () {
        setDuration(Number(button.dataset.duration));
      });
    });

    els.durationCustom.addEventListener('input', handleCustomDurationInput);
    els.durationCustom.addEventListener('change', handleCustomDurationChange);
    els.durationCustom.addEventListener('keydown', function (event) {
      if (event.key === 'Enter') {
        event.preventDefault();
        els.durationCustom.blur();
      }
    });

    els.aspectRadios.forEach(function (radio) {
      radio.addEventListener('change', function () {
        if (radio.checked) handleAspectChange(radio.value);
      });
    });

    els.formatRadios.forEach(function (radio) {
      radio.addEventListener('change', function () {
        if (!radio.checked) return;
        state.formatKind = radio.value;
        handleSettingsChanged();
      });
    });

    els.themeRadios.forEach(function (radio) {
      radio.addEventListener('change', function () {
        if (!radio.checked) return;
        state.themeId = radio.value;
        handleSettingsChanged();
      });
    });

    els.showTimer.addEventListener('change', function () {
      state.showTimer = els.showTimer.checked;
      handleSettingsChanged();
    });

    els.fadeIn.addEventListener('change', function () {
      state.fadeIn = els.fadeIn.checked;
      handleSettingsChanged();
    });

    els.bgImage.addEventListener('change', handleImageSelect);
    els.fileDrop.addEventListener('dragenter', handleImageDragOver);
    els.fileDrop.addEventListener('dragover', handleImageDragOver);
    els.fileDrop.addEventListener('dragleave', handleImageDragLeave);
    els.fileDrop.addEventListener('drop', handleImageDrop);
    // Глобальная защита от открытия файла браузером при броске мимо зоны загрузки.
    document.addEventListener('dragover', handleDocumentDragOver);
    document.addEventListener('drop', handleDocumentDrop);
    els.removeImageBtn.addEventListener('click', removeImage);

    els.downloadBtn.addEventListener('click', startRecording);
    els.cancelRecordBtn.addEventListener('click', cancelRecording);
    els.pngBtn.addEventListener('click', downloadPng);
    els.copyBtn.addEventListener('click', copyText);

    // Превью замирает в скрытой вкладке и оживает при возврате.
    document.addEventListener('visibilitychange', handleDocumentVisibilityChange);

    // Предупреждаем о случайном закрытии/перезагрузке страницы во время записи.
    window.addEventListener('beforeunload', function (event) {
      if (!recording) return;
      event.preventDefault();
      event.returnValue = '';
    });

    window.addEventListener('resize', fitPreviewBox, { passive: true });
    window.addEventListener('load', fitPreviewBox);
  }

  function initResizeObserver() {
    if (typeof window.ResizeObserver !== 'function') return;
    var observer = new window.ResizeObserver(function () {
      // Реагируем только на изменение ширины контейнера, чтобы не зациклиться
      // на изменении высоты страницы при подгонке размера превью.
      if (els.previewStage.clientWidth !== lastMeasuredStageWidth) fitPreviewBox();
    });
    observer.observe(els.previewStage);
  }

  // Следит, находится ли блок превью во вьюпорте: вне экрана анимационный цикл
  // останавливается, а при появлении снова запускается через schedulePreview().
  function initPreviewVisibilityObserver() {
    if (typeof window.IntersectionObserver !== 'function') return;
    var observer = new window.IntersectionObserver(function (entries) {
      var entry = entries[entries.length - 1];
      var visible = Boolean(entry && entry.isIntersecting);
      if (visible === previewStageVisible) return;

      previewStageVisible = visible;
      if (previewStageVisible) {
        schedulePreview(true);
      } else {
        cancelPreviewLoop();
      }
    }, { threshold: 0.01 });
    observer.observe(els.previewStage);
  }

  function init() {
    ctx = els.canvas.getContext('2d', { alpha: false }) || els.canvas.getContext('2d');
    if (!ctx) {
      els.downloadBtn.disabled = true;
      els.pngBtn.disabled = true;
      els.copyBtn.disabled = true;
      setRecordStatus('Не удалось инициализировать canvas в этом браузере. Обновите браузер и попробуйте снова.', 'error');
      return;
    }

    // Начальный шаблон и текст.
    var initialTemplate = TEMPLATES[0];
    state.templateId = initialTemplate.id;
    els.text.value = initialTemplate.text;
    els.templateRadios.forEach(function (radio) {
      radio.checked = radio.value === initialTemplate.id;
    });

    initFormatOptions();

    state.duration = DEFAULT_DURATION;
    state.lastValidDuration = DEFAULT_DURATION;
    els.durationCustom.value = String(DEFAULT_DURATION);
    state.aspectId = getCheckedValue(els.aspectRadios) || '9x16';
    state.themeId = getCheckedValue(els.themeRadios) || 'dark';
    state.showTimer = els.showTimer.checked;
    state.fadeIn = els.fadeIn.checked;

    applyAspectToCanvas();
    syncDurationPresets();
    bindEvents();
    initResizeObserver();
    initPreviewVisibilityObserver();
    fitPreviewBox();

    refreshView();
    setRecordStatus('', '');
    setUtilityStatus('', '');
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
