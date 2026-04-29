/* eslint-disable no-var */
/*
  Проверка материалов для БАЗИС-Мебельщик / Node.js 20

  Делает:
  - читает materials_base.csv рядом со скриптом;
  - собирает материалы панелей из текущей модели;
  - ищет похожий материал в базе;
  - учитывает толщину панели;
  - показывает отчёт;
  - НИЧЕГО автоматически не меняет.
*/

'use strict';

var fs = require('fs');
var path = require('path');

// =============================
// НАСТРОЙКИ
// =============================

var CONFIG = {
	baseFileName: 'materials_base.csv',
	reportFileName: 'materials_check_report.txt',

	minGoodScore: 55,
	maxVariants: 5,
	maxAlertLength: 3500,

	stopWords: [
		'MM', 'M',
		'PAL', 'PLACA', 'PLACAJ',
		'MDF', 'LDSP', 'DSP',
		'KRONOSPAN', 'EGGER', 'SWISSPAN',
		'MAT', 'LUC', 'LUCIOS',
		'FOAIE', 'FOI', 'BUC',
		'UK', 'CLIENT', 'CLIENTULUI',
		'DIM', 'FORMAT',
		'MM2'
	],

	wordAliases: {
		'КАРАМЕЛЬ': 'CARAMEL',
		'КАРАМЕЛ': 'CARAMEL',
		'CARAMEL': 'CARAMEL',

		'ФРАНКЛИН': 'FRANKLIN',
		'FRANKLIN': 'FRANKLIN',

		'ДУБ': 'OAK',
		'СТЕЖАР': 'OAK',
		'STEJAR': 'OAK',
		'OAK': 'OAK',

		'ОРЕХ': 'WALNUT',
		'NUC': 'WALNUT',
		'WALNUT': 'WALNUT',

		'СЕРЫЙ': 'GREY',
		'СЕРЫИ': 'GREY',
		'СІРИЙ': 'GREY',
		'GRI': 'GREY',
		'GREY': 'GREY',
		'GRAY': 'GREY',

		'СЕРЕБРО': 'SILVER',
		'СИЛЬВЕР': 'SILVER',
		'SILVER': 'SILVER',

		'КАМЕНЬ': 'STONE',
		'PIATRA': 'STONE',
		'STONE': 'STONE',

		'БЕЛЫЙ': 'WHITE',
		'БЕЛЫИ': 'WHITE',
		'ALB': 'WHITE',
		'WHITE': 'WHITE',

		'ЧЕРНЫЙ': 'BLACK',
		'ЧЕРНЫИ': 'BLACK',
		'NEGRU': 'BLACK',
		'BLACK': 'BLACK'
	}
};

// =============================
// ЗАПУСК
// =============================

main();

function main() {
	try {
		var scriptDir = getScriptDir();
		var csvPath = path.join(scriptDir, CONFIG.baseFileName);

		if (!fs.existsSync(csvPath)) {
			showMessage(
				'Не найден файл базы материалов:\n\n' +
				csvPath +
				'\n\nСоздай рядом со скриптом файл materials_base.csv\n\n' +
				'Формат:\n' +
				'KS K546 RW CARAMEL FRANKLIN WALNUT;18'
			);
			return;
		}

		var baseRecords = loadMaterialsBase(csvPath);

		if (!baseRecords.length) {
			showMessage('База материалов пустая или не прочиталась:\n' + csvPath);
			return;
		}

		var panels = collectPanelsFromBasis();

		if (!panels.length) {
			showMessage(
				'Не удалось найти панели в модели.\n\n' +
				'Скорее всего, нужно подстроить чтение материалов под твою версию БАЗИС.\n\n' +
				'Проблемное место:\n' +
				'collectPanelsFromBasis(), readPanelMaterialName(), readPanelThickness()'
			);
			return;
		}

		var uniqueMaterials = groupClientMaterials(panels);

		if (!uniqueMaterials.length) {
			showMessage('В модели не найдено материалов для проверки.');
			return;
		}

		var results = [];

		for (var i = 0; i < uniqueMaterials.length; i++) {
			var item = uniqueMaterials[i];
			var match = findBestMaterialMatch(item, baseRecords);

			results.push({
				source: item,
				match: match
			});
		}

		var report = buildReport(results, baseRecords.length, panels.length);

		if (report.length > CONFIG.maxAlertLength) {
			var reportPath = path.join(scriptDir, CONFIG.reportFileName);
			fs.writeFileSync(reportPath, report, 'utf8');

			showMessage(
				'Проверка материалов завершена.\n\n' +
				'Панелей проверено: ' + panels.length + '\n' +
				'Уникальных материалов: ' + uniqueMaterials.length + '\n\n' +
				'Отчёт слишком длинный, записал в файл:\n' +
				reportPath
			);
		} else {
			showMessage(report);
		}

	} catch (e) {
		showMessage('Ошибка скрипта:\n\n' + getErrorText(e));
	}
}

// =============================
// ЧТЕНИЕ CSV БАЗЫ
// =============================

function loadMaterialsBase(filePath) {
	var raw = fs.readFileSync(filePath, 'utf8');

	raw = raw.replace(/^\uFEFF/, '');

	var lines = raw.split(/\r?\n/);
	var records = [];

	for (var i = 0; i < lines.length; i++) {
		var line = trim(lines[i]);

		if (!line) continue;

		var parts = splitCsvLine(line);

		if (parts.length < 2) continue;

		var name = trim(parts[0]);
		var thickness = parseThickness(parts[1]);

		if (!name || thickness === null) continue;

		records.push(buildMaterialRecord(name, thickness, i + 1));
	}

	return records;
}

function splitCsvLine(line) {
	if (line.indexOf(';') !== -1) return line.split(';');
	if (line.indexOf('\t') !== -1) return line.split('\t');
	return line.split(',');
}

function buildMaterialRecord(name, thickness, lineNumber) {
	var normalized = normalizeText(name);
	var codeData = extractCodeData(name);

	return {
		name: name,
		thickness: thickness,
		lineNumber: lineNumber,
		normalized: normalized,
		tokens: getUsefulTokens(normalized),

		codes: {
			full: codeData.codes.full || [],
			loose: codeData.codes.loose || []
		},

		numbers: codeData.numbers || [],

		isOSB: /\bOSB\b/i.test(name),
		isPAL: /\bPAL\b/i.test(name),
		isBrut: /\bBRUT\b/i.test(name)
	};
}

// =============================
// СБОР ПАНЕЛЕЙ ИЗ БАЗИСА
// =============================

function collectPanelsFromBasis() {
	var panels = [];

	/*
	  В БАЗИС у разных версий API может отличаться.
	  Тут сделана универсальная попытка.
  
	  Если панелей не найдёт — надо будет подставить твой рабочий способ обхода модели.
	*/

	try {
		if (typeof Model !== 'undefined') {
			walkBasisObject(Model, panels);
		}
	} catch (e1) {}

	try {
		if (!panels.length && typeof ActiveDocument !== 'undefined' && ActiveDocument.Model) {
			walkBasisObject(ActiveDocument.Model, panels);
		}
	} catch (e2) {}

	try {
		if (!panels.length && typeof Action !== 'undefined' && Action.Model) {
			walkBasisObject(Action.Model, panels);
		}
	} catch (e3) {}

	return panels;
}

function walkBasisObject(obj, panels) {
	if (!obj) return;

	if (isPanelObject(obj)) {
		var materialName = readPanelMaterialName(obj);
		var thickness = readPanelThickness(obj);

		if (materialName && thickness !== null) {
			panels.push({
				object: obj,
				materialName: materialName,
				thickness: thickness
			});
		}

		return;
	}

	// Массив
	if (Array.isArray(obj)) {
		for (var a = 0; a < obj.length; a++) {
			walkBasisObject(obj[a], panels);
		}
		return;
	}

	// Count + []
	try {
		if (typeof obj.Count === 'number') {
			for (var i = 0; i < obj.Count; i++) {
				try {
					walkBasisObject(obj[i], panels);
				} catch (e1) {}
			}
		}
	} catch (e2) {}

	// Count + Items()
	try {
		if (typeof obj.Count === 'number' && typeof obj.Items === 'function') {
			for (var j = 0; j < obj.Count; j++) {
				try {
					walkBasisObject(obj.Items(j), panels);
				} catch (e3) {}
			}
		}
	} catch (e4) {}

	// Objects
	try {
		if (obj.Objects) {
			walkBasisObject(obj.Objects, panels);
		}
	} catch (e5) {}

	// Children
	try {
		if (obj.Children) {
			walkBasisObject(obj.Children, panels);
		}
	} catch (e6) {}

	// Panels
	try {
		if (obj.Panels) {
			walkBasisObject(obj.Panels, panels);
		}
	} catch (e7) {}

	// Components
	try {
		if (obj.Components) {
			walkBasisObject(obj.Components, panels);
		}
	} catch (e8) {}
}

function isPanelObject(obj) {
	if (!obj) return false;

	var materialName = readPanelMaterialName(obj);
	var thickness = readPanelThickness(obj);

	if (materialName && thickness !== null) return true;

	try {
		var typeName = String(obj.constructor && obj.constructor.name || '');
		if (/panel|панел/i.test(typeName) && thickness !== null) return true;
	} catch (e1) {}

	try {
		if (obj.ArtPos !== undefined && thickness !== null) return true;
	} catch (e2) {}

	return false;
}

function readPanelMaterialName(panel) {
	var candidates = [
		'MaterialName',
		'Material',
		'MatName',
		'NameMaterial',
		'PanelMaterial',
		'TextureName',
		'Material_Name',
		'MaterialStr',
		'MaterialText'
	];

	for (var i = 0; i < candidates.length; i++) {
		try {
			var v = panel[candidates[i]];
			var s = valueToString(v);
			if (s) return s;
		} catch (e1) {}
	}

	// Частый вариант: panel.Material.Name
	try {
		if (panel.Material) {
			var m = valueToString(panel.Material.Name || panel.Material.MaterialName || panel.Material);
			if (m) return m;
		}
	} catch (e2) {}

	// Пласти / текстуры
	try {
		if (panel.Plastics && panel.Plastics.Count > 0) {
			var p0 = null;

			try {
				p0 = panel.Plastics[0];
			} catch (e3) {}

			if (!p0) {
				try {
					p0 = panel.Plastics.Items(0);
				} catch (e4) {}
			}

			if (p0) {
				var ps = valueToString(p0.MaterialName || p0.Material || p0.Name);
				if (ps) return ps;
			}
		}
	} catch (e5) {}

	try {
		if (panel.Texture) {
			var ts = valueToString(panel.Texture.Name || panel.Texture.MaterialName || panel.Texture);
			if (ts) return ts;
		}
	} catch (e6) {}

	return '';
}

function readPanelThickness(panel) {
	var candidates = [
		'Thickness',
		'Thick',
		'MaterialThickness',
		'PanelThickness',
		'Depth',
		'SizeZ',
		'ZSize'
	];

	for (var i = 0; i < candidates.length; i++) {
		try {
			var n = parseThickness(panel[candidates[i]]);
			if (n !== null) return n;
		} catch (e1) {}
	}

	try {
		if (panel.Material && panel.Material.Thickness !== undefined) {
			var m = parseThickness(panel.Material.Thickness);
			if (m !== null) return m;
		}
	} catch (e2) {}

	return null;
}

// =============================
// ГРУППИРОВКА МАТЕРИАЛОВ
// =============================

function groupClientMaterials(panels) {
	var map = {};
	var result = [];

	for (var i = 0; i < panels.length; i++) {
		var p = panels[i];

		var name = trim(p.materialName);
		var thickness = parseThickness(p.thickness);

		if (!name || thickness === null) continue;

		var key = normalizeText(name) + '|' + thickness;

		if (!map[key]) {
			var codeData = extractCodeData(name);

			map[key] = {
				materialName: name,
				thickness: thickness,
				count: 0,
				normalized: normalizeText(name),
				tokens: getUsefulTokens(normalizeText(name)),

				codes: {
					full: codeData.codes.full || [],
					loose: codeData.codes.loose || []
				},

				numbers: codeData.numbers || []
			};

			result.push(map[key]);
		}

		map[key].count++;
	}

	return result;
}

// =============================
// ПОИСК СОВПАДЕНИЙ
// =============================

function findBestMaterialMatch(client, baseRecords) {
	var candidates = [];

	for (var i = 0; i < baseRecords.length; i++) {
		var rec = baseRecords[i];

		if (!sameThickness(client.thickness, rec.thickness)) {
			continue;
		}

		var scoreInfo = scoreMaterial(client, rec);

		if (scoreInfo.score > 0) {
			candidates.push({
				record: rec,
				score: scoreInfo.score,
				reason: scoreInfo.reason
			});
		}
	}

	candidates.sort(function (a, b) {
		return b.score - a.score;
	});

	if (!candidates.length) {
		return {
			status: 'not_found',
			score: 0,
			variants: [],
			reason: 'Нет совпадений с толщиной ' + client.thickness + ' мм'
		};
	}

	var best = candidates[0];

	if (best.score < CONFIG.minGoodScore) {
		return {
			status: 'weak',
			score: best.score,
			variants: candidates.slice(0, CONFIG.maxVariants),
			reason: 'Слабое совпадение'
		};
	}

	var sameScore = [];

	for (var j = 0; j < candidates.length; j++) {
		if (Math.abs(candidates[j].score - best.score) <= 3) {
			sameScore.push(candidates[j]);
		}
	}

	if (sameScore.length > 1) {
		return {
			status: 'multiple',
			score: best.score,
			variants: sameScore.slice(0, CONFIG.maxVariants),
			reason: 'Найдено несколько похожих материалов'
		};
	}

	return {
		status: 'ok',
		score: best.score,
		variants: [best],
		reason: best.reason
	};
}

function scoreMaterial(client, rec) {
	var score = 0;
	var reasons = [];

	// Защита от undefined.
	client.codes = client.codes || {full: [], loose: []};
	rec.codes = rec.codes || {full: [], loose: []};

	client.codes.full = client.codes.full || [];
	client.codes.loose = client.codes.loose || [];
	rec.codes.full = rec.codes.full || [];
	rec.codes.loose = rec.codes.loose || [];

	client.numbers = client.numbers || [];
	rec.numbers = rec.numbers || [];
	client.tokens = client.tokens || [];
	rec.tokens = rec.tokens || [];

	// OSB отдельно.
	if (containsWord(client.normalized, 'OSB') || rec.isOSB) {
		if (containsWord(client.normalized, 'OSB') && rec.isOSB) {
			score += 80;
			reasons.push('OSB + толщина');
		} else {
			return {score: 0, reason: ''};
		}
	}

	// PAL.
	if (containsWord(client.normalized, 'PAL') && rec.isPAL) {
		score += 25;
		reasons.push('PAL');
	}

	// BRUT.
	if (containsWord(client.normalized, 'BRUT') && rec.isBrut) {
		score += 40;
		reasons.push('BRUT');
	}

	// Полный код: K546RW, U540VL, H1334ST9.
	var fullCodeHit = intersection(client.codes.full, rec.codes.full);

	if (fullCodeHit.length) {
		score += 100;
		reasons.push('полный код ' + fullCodeHit[0]);
	}

	// Свободный код без первой буквы: 546RW.
	var looseCodeHit = intersection(client.codes.loose, rec.codes.loose);

	if (looseCodeHit.length) {
		score += 85;
		reasons.push('код ' + looseCodeHit[0]);
	}

	// Только номер: 546.
	var numberHit = intersection(client.numbers, rec.numbers);

	if (numberHit.length) {
		score += 60;
		reasons.push('номер ' + numberHit[0]);
	}

	// Слова из названия.
	var wordHits = intersection(client.tokens, rec.tokens);

	if (wordHits.length) {
		var add = Math.min(25, wordHits.length * 8);
		score += add;
		reasons.push('слова: ' + wordHits.join(', '));
	}

	// Если кодов нет, но слова сильные.
	if (!client.codes.full.length && !client.codes.loose.length && !client.numbers.length) {
		if (wordHits.length >= 2) {
			score += 25;
		}
	}

	if (score > 100) score = 100;

	return {
		score: score,
		reason: reasons.join('; ')
	};
}

// =============================
// ИЗВЛЕЧЕНИЕ КОДОВ
// =============================

function extractCodeData(text) {
	var cleaned = normalizeForCode(text);
	var tokens = cleaned.split(/\s+/).filter(Boolean);

	var full = {};
	var loose = {};
	var numbers = {};

	for (var i = 0; i < tokens.length; i++) {
		var t = tokens[i];

		if (isBadCodeToken(t)) continue;

		/*
		  Примеры:
		  K546
		  K546RW
		  U540VL
		  H1334ST9
		  W1000
		  F186
		  546RW
		  0003
		  K546 RW
		*/

		var m1 = t.match(/^([A-Z]{0,2})(\d{3,4})([A-Z0-9]{0,5})$/);

		if (m1) {
			var prefix = m1[1] || '';
			var num = m1[2];
			var suffix = m1[3] || '';

			// Если написано K546 RW — добираем RW следующим токеном.
			if (!suffix && i + 1 < tokens.length) {
				var next = tokens[i + 1];

				if (/^[A-Z]{1,4}$/.test(next) && !isStopCodeSuffix(next)) {
					suffix = next;
				}
			}

			var codeFull = prefix + num + suffix;

			if (codeFull.length >= 3) {
				full[codeFull] = true;
			}

			if (num + suffix) {
				loose[num + suffix] = true;
			}

			numbers[num] = true;

			// Клиент пишет 546RW, а база KS K546 RW.
			if (!prefix && suffix) {
				full['K' + num + suffix] = true;
			}

			continue;
		}
	}

	return {
		codes: {
			full: Object.keys(full),
			loose: Object.keys(loose)
		},
		numbers: Object.keys(numbers)
	};
}

function normalizeForCode(text) {
	var s = String(text || '').toUpperCase();

	s = s.replace(/Ё/g, 'Е');

	s = s.replace(/[ĂÂ]/g, 'A');
	s = s.replace(/[Î]/g, 'I');
	s = s.replace(/[ȘŞ]/g, 'S');
	s = s.replace(/[ȚŢ]/g, 'T');

	// Убираем размеры листа: 2.80X2.07 / 2800X2070.
	s = s.replace(/\b\d+([.,]\d+)?\s*[XХ]\s*\d+([.,]\d+)?\b/g, ' ');

	// Убираем толщины: 18MM / 18 MM.
	s = s.replace(/\b\d{1,2}\s*MM\b/g, ' ');

	// Символы в пробелы.
	s = s.replace(/[()[\]{}.,;:\/\\\-+_=*"'`~!?]/g, ' ');

	// Всё лишнее убрать.
	s = s.replace(/[^A-ZА-ЯЁ0-9\s]/g, ' ');

	s = s.replace(/\s+/g, ' ');

	return trim(s);
}

function isBadCodeToken(t) {
	if (!t) return true;

	if (/^\d{1,2}$/.test(t)) return true;
	if (/^\d{1,2}MM$/.test(t)) return true;
	if (/^\d+[XХ]\d+$/.test(t)) return true;

	var bad = {
		'MM': true,
		'KS': true,
		'SW': true,
		'PAL': true,
		'OSB': true,
		'MDF': true,
		'DSP': true,
		'LDSP': true,
		'EGGER': true,
		'KRONOSPAN': true
	};

	return !!bad[t];
}

function isStopCodeSuffix(s) {
	var bad = {
		'MM': true,
		'MAT': true,
		'PAL': true,
		'OSB': true,
		'MDF': true,
		'UK': true,
		'BRUT': true
	};

	return !!bad[s];
}

// =============================
// НОРМАЛИЗАЦИЯ ТЕКСТА
// =============================

function normalizeText(text) {
	var s = String(text || '').toUpperCase();

	s = s.replace(/Ё/g, 'Е');

	s = s.replace(/[ĂÂ]/g, 'A');
	s = s.replace(/[Î]/g, 'I');
	s = s.replace(/[ȘŞ]/g, 'S');
	s = s.replace(/[ȚŢ]/g, 'T');

	// Размеры листа.
	s = s.replace(/\b\d+([.,]\d+)?\s*[XХ]\s*\d+([.,]\d+)?\b/g, ' ');

	// Символы.
	s = s.replace(/[()[\]{}.,;:\/\\\-+_=*"'`~!?]/g, ' ');

	s = s.replace(/\s+/g, ' ');
	s = trim(s);

	return s;
}

function getUsefulTokens(normalizedText) {
	var raw = normalizedText.split(/\s+/);
	var out = {};
	var stop = {};

	for (var i = 0; i < CONFIG.stopWords.length; i++) {
		stop[CONFIG.stopWords[i]] = true;
	}

	for (var j = 0; j < raw.length; j++) {
		var t = raw[j];

		if (!t) continue;
		if (stop[t]) continue;

		// Толщина.
		if (/^\d{1,2}$/.test(t)) continue;

		// Очень короткое.
		if (t.length < 2) continue;

		if (CONFIG.wordAliases[t]) {
			t = CONFIG.wordAliases[t];
		}

		out[t] = true;
	}

	return Object.keys(out);
}

// =============================
// ОТЧЁТ
// =============================

function buildReport(results, baseCount, panelCount) {
	var lines = [];

	lines.push('ПРОВЕРКА МАТЕРИАЛОВ');
	lines.push('===================');
	lines.push('');
	lines.push('Материалов в базе: ' + baseCount);
	lines.push('Панелей проверено: ' + panelCount);
	lines.push('Уникальных материалов в модели: ' + results.length);
	lines.push('');

	var ok = 0;
	var multiple = 0;
	var weak = 0;
	var notFound = 0;

	for (var i = 0; i < results.length; i++) {
		var status = results[i].match.status;

		if (status === 'ok') ok++;
		else if (status === 'multiple') multiple++;
		else if (status === 'weak') weak++;
		else notFound++;
	}

	lines.push('Найдено точно: ' + ok);
	lines.push('Несколько вариантов: ' + multiple);
	lines.push('Слабые совпадения: ' + weak);
	lines.push('Не найдено: ' + notFound);
	lines.push('');
	lines.push('-------------------');
	lines.push('');

	for (var j = 0; j < results.length; j++) {
		appendMaterialResult(lines, j + 1, results[j]);
	}

	return lines.join('\n');
}

function appendMaterialResult(lines, index, result) {
	var src = result.source;
	var match = result.match;

	lines.push(index + ') Клиентский материал:');
	lines.push('   ' + src.materialName);
	lines.push('   Толщина панели: ' + src.thickness + ' мм');
	lines.push('   Деталей с этим материалом: ' + src.count);

	if (match.status === 'ok') {
		var v = match.variants[0];

		lines.push('   Статус: НАЙДЕНО');
		lines.push('   Предложение: ' + v.record.name);
		lines.push('   Уверенность: ' + v.score + '%');
		lines.push('   Причина: ' + v.reason);

	} else if (match.status === 'multiple') {
		lines.push('   Статус: НЕСКОЛЬКО ВАРИАНТОВ');
		lines.push('   Уверенность: ' + match.score + '%');
		lines.push('   Варианты:');

		for (var i = 0; i < match.variants.length; i++) {
			lines.push(
				'   - ' +
				match.variants[i].record.name +
				'  [' +
				match.variants[i].score +
				'%; ' +
				match.variants[i].reason +
				']'
			);
		}

	} else if (match.status === 'weak') {
		lines.push('   Статус: СЛАБОЕ СОВПАДЕНИЕ');
		lines.push('   Лучшие варианты:');

		for (var w = 0; w < match.variants.length; w++) {
			lines.push(
				'   - ' +
				match.variants[w].record.name +
				'  [' +
				match.variants[w].score +
				'%; ' +
				match.variants[w].reason +
				']'
			);
		}

	} else {
		lines.push('   Статус: НЕ НАЙДЕНО');
		lines.push('   Причина: ' + match.reason);
	}

	lines.push('');
}

// =============================
// УТИЛИТЫ
// =============================

function sameThickness(a, b) {
	var x = parseThickness(a);
	var y = parseThickness(b);

	if (x === null || y === null) return false;

	return Math.abs(x - y) < 0.2;
}

function parseThickness(v) {
	if (v === null || typeof v === 'undefined') return null;

	var s = String(v).replace(',', '.');
	var m = s.match(/(\d+(\.\d+)?)/);

	if (!m) return null;

	var n = parseFloat(m[1]);

	if (!isFinite(n)) return null;

	return Math.round(n * 10) / 10;
}

function intersection(a, b) {
	a = a || [];
	b = b || [];

	var map = {};
	var out = [];

	for (var i = 0; i < a.length; i++) {
		map[a[i]] = true;
	}

	for (var j = 0; j < b.length; j++) {
		if (map[b[j]]) {
			out.push(b[j]);
		}
	}

	return out;
}

function containsWord(normalizedText, word) {
	var re = new RegExp('(^|\\s)' + escapeRegExp(word) + '(\\s|$)');
	return re.test(normalizedText || '');
}

function escapeRegExp(s) {
	return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function trim(s) {
	return String(s || '').replace(/^\s+|\s+$/g, '');
}

function valueToString(v) {
	if (v === null || typeof v === 'undefined') return '';

	if (typeof v === 'string') return trim(v);

	try {
		if (typeof v.Name === 'string') return trim(v.Name);
	} catch (e1) {}

	try {
		if (typeof v.MaterialName === 'string') return trim(v.MaterialName);
	} catch (e2) {}

	try {
		return trim(String(v));
	} catch (e3) {}

	return '';
}

function getScriptDir() {
	if (typeof __dirname !== 'undefined') {
		return __dirname;
	}

	try {
		return path.dirname(process.argv[1]);
	} catch (e1) {}

	return process.cwd();
}

function getErrorText(e) {
	if (!e) return 'Неизвестная ошибка';
	if (e.stack) return e.stack;
	if (e.message) return e.message;
	return String(e);
}

function showMessage(text) {
	try {
		if (typeof alert === 'function') {
			alert(text);
			return;
		}
	} catch (e1) {}

	try {
		if (typeof Action !== 'undefined' && typeof Action.Message === 'function') {
			Action.Message(text);
			return;
		}
	} catch (e2) {}

	try {
		if (typeof MessageBox === 'function') {
			MessageBox(text);
			return;
		}
	} catch (e3) {}

	try {
		console.log(text);
	} catch (e4) {}
}