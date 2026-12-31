'use strict';
// ============================================================
// 0.87 (01.01.2027) — регрессии по результатам аудита кода.
// Каждый блок — конкретный найденный баг и проверка, что он не вернулся.
// ============================================================
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mto-audit087-'));
const P = (f) => path.join(tmp, f);

(async () => {
  // 1. overlay.sanitizeGeo: null/'' — не координаты (раньше x:null → 0).
  const { sanitizeGeo } = require('../server/overlay');
  assert.strictEqual(sanitizeGeo({ w: 500, h: 120, x: null, y: null }), null, 'sanitizeGeo: x/y null → null');
  assert.strictEqual(sanitizeGeo({ w: 500, h: 120, x: '', y: '10' }), null, 'sanitizeGeo: x пустой → null');
  assert.deepStrictEqual(sanitizeGeo({ w: 500, h: 120, x: -1920, y: -1080 }), { x: -1920, y: -1080, w: 500, h: 120 }, 'отрицательные координаты по-прежнему допустимы');

  // 2. varloc: язык только из UI_LANGS (__proto__ не пишет в Object.prototype);
  //    localize не отдаёт удалённый устаревший автоперевод.
  const varloc = require('../server/varloc');
  const VL = new varloc.VarLocStore(fs.mkdirSync(P('varloc'), { recursive: true }) || P('varloc'));
  assert.strictEqual(VL.putAuto('C:/G/A.exe', '__proto__', 'eng', 'VarA', 'X', ''), null, 'putAuto: __proto__ отклонён');
  assert.strictEqual(Object.prototype.polluted, undefined);
  const su = VL.setUser('C:/G/A.exe', '__proto__', 'VarA', 'X', '');
  assert.strictEqual(su.ok, false, 'setUser: неизвестный язык → ошибка');
  assert.strictEqual(VL.importDoc('C:/G/A.exe', 'constructor', { entries: {} }).ok, false, 'importDoc: неизвестный язык → ошибка');
  // Устаревший auto при смене движка: в ответе localize его быть не должно.
  VL.putAuto('C:/G/A.exe', 'ru', 'mv', 'VarX', 'Мой перевод', '');
  const loc = VL.localize('C:/G/A.exe', 'ru', 'rgss', [{ name: 'VarX', kind: 'variable' }]);
  assert.ok(!loc.entries.VarX, 'устаревший auto (движок сменился) не возвращается в entries: ' + JSON.stringify(loc.entries));

  // 3. glossary: термин __proto__ не теряется в get() и виден apply().
  const { GlossaryStore } = require('../server/glossary');
  const GS = new GlossaryStore(fs.mkdirSync(P('gloss'), { recursive: true }) || P('gloss'));
  GS.set('', '__proto__', 'ПРОТО');
  const gm = GS.get('');
  assert.ok(Object.prototype.hasOwnProperty.call(gm, '__proto__'), 'glossary.get(): собственный ключ __proto__');
  assert.strictEqual(gm['__proto__'], 'ПРОТО');
  assert.strictEqual(Object.prototype.polluted, undefined);

  // 4. mapper.remove(action, exe) без профиля НЕ трогает общую таблицу.
  const { Mapper } = require('../server/mapper');
  const MP = new Mapper(P('mappings.json'));
  const sharedBefore = MP.get('next-line');
  assert.strictEqual(MP.remove('next-line', 'C:/Games/NoProfile/Game.exe'), false, 'remove(exe без профиля) → false');
  assert.deepStrictEqual(MP.get('next-line'), sharedBefore, 'общая привязка не удалена');
  // с профилем — удаляется только в профиле
  MP.set('next-line', { key: 'KeyN' }, 'C:/Games/Prof/Game.exe');
  assert.strictEqual(MP.remove('next-line', 'C:/Games/Prof/Game.exe'), true);
  assert.deepStrictEqual(MP.get('next-line'), sharedBefore, 'общая таблица не тронута и при профиле');
  assert.strictEqual(MP.get('next-line', 'C:/Games/Prof/Game.exe'), null, 'в профиле удалено');

  // 5. evalmv: протухшая команда не отдаётся хуку при poll (TTL).
  const { EvalMvQueue } = require('../server/evalmv');
  const Q = new EvalMvQueue({ ttlMs: 30 });
  Q.enqueue('C:/G/B.exe', 'return 1');
  await new Promise(r => setTimeout(r, 60));
  assert.deepStrictEqual(Q.poll('C:/G/B.exe'), [], 'poll: команда старше TTL выброшена');
  assert.strictEqual(Q.getResult(Q.enqueue('C:/G/B.exe', 'return 2').id).pending, true);

  // 6. renpyvars: delta не ''/boolean, ровно одно из value/delta; опрос
  //    незнакомой игры не создаёт запись (и не вытесняет чужую очередь).
  const { RenpyVars } = require('../server/renpyvars');
  const RV = new RenpyVars();
  assert.strictEqual(RV.set('C:/G/C.exe', 'x', { delta: '' }).ok, false, "delta '' → ошибка");
  assert.strictEqual(RV.set('C:/G/C.exe', 'x', { delta: 1, value: 5 }).ok, false, 'delta+value → ошибка');
  RV.set('C:/G/Real.exe', 'money', { value: '5' });
  const before = RV.games.size;
  assert.strictEqual(RV.takeCommands('C:/G/Junk.exe').length, 0);
  RV.snapshotFor('C:/G/Junk.exe');
  assert.strictEqual(RV.games.size, before, 'опрос чужой игры не создаёт запись');
  assert.strictEqual(RV.takeCommands('C:/G/Real.exe').length, 1, 'очередь реальной игры цела');

  // 7. cheathist: дробные id в снимке отбрасываются (не восстанавливаются в id=1).
  const { sanitizeState } = require('../server/cheathist');
  const st = sanitizeState({ variables: [{ id: 1.5, v: 5 }, { id: 2, v: 7 }], switches: [{ id: 3.2, v: true }] });
  assert.deepStrictEqual(Object.keys(st.variables), ['2'], 'id 1.5 отброшен');
  assert.deepStrictEqual(Object.keys(st.switches), [], 'id 3.2 отброшен');

  // 8. cheatpresets: пресет без id получает стабильный id (list/get по id работают).
  const { CheatPresetStore } = require('../server/cheatpresets');
  fs.writeFileSync(P('presets.json'), JSON.stringify({ v: 1, presets: [{ name: 'A', engine: 'mv', commands: ['$gameVariables.setValue(1,1)'], enabled: 1 }] }));
  const PS = new CheatPresetStore(P('presets.json'));
  const id1 = PS.list()[0] && PS.list()[0].id;
  const id2 = PS.list()[0] && PS.list()[0].id;
  assert.ok(id1, 'id выдан');
  assert.strictEqual(id1, id2, 'id стабилен между чтениями');
  assert.ok(PS.get(id1), 'get(id) находит пресет');
  const en = PS.setEnabled(id1, false);
  assert.ok(en && en.enabled === 0, 'setEnabled(id) работает');

  // 9. xp3: архив с MZ-префиксом (exe-вложение) читается после фикса base.
  const { buildXp3 } = require('../server/xp3write');
  const { openXp3 } = require('../server/xp3');
  const arcBuf = buildXp3([{ name: 'data/a.txt', data: Buffer.from('hello xp3') }]);
  const mz = Buffer.alloc(64);
  mz.writeUInt16LE(0x5a4d, 0); // 'MZ'
  const emb = openXp3(Buffer.concat([mz, arcBuf]));
  assert.ok(emb.names().includes('data/a.txt'), 'MZ-префикс: запись найдена');
  assert.strictEqual(emb.read('data/a.txt').toString('utf8'), 'hello xp3', 'MZ-префикс: данные читаются');

  // 10. uelocres: v1 (Compact) — SourceStringHash читается всегда, round-trip.
  const { serializeLocres, parseLocres } = require('../server/uelocres');
  const docV1 = {
    version: 1, hasMagic: true, entriesCount: null,
    namespaces: [{ nameHash: null, name: 'NS', keys: [{ keyHash: null, key: 'K', sourceStringHash: Buffer.from([1, 2, 3, 4]), stringIndex: 0, value: null }] }],
    table: [{ value: 'Hello', refCount: null }]
  };
  const v1buf = serializeLocres(docV1);
  const v1 = parseLocres(v1buf);
  assert.strictEqual(v1.namespaces[0].keys[0].key, 'K', 'locres v1: ключ');
  assert.strictEqual(v1.namespaces[0].keys[0].stringIndex, 0, 'locres v1: stringIndex (не съехало на 4 байта)');
  assert.strictEqual(v1.namespaces[0].keys[0].value, 'Hello', 'locres v1: значение из таблицы');

  // 11. godottext RSCC: round-trip при payload, кратном chunkSize (4096).
  //     Godot пишет floor(total/chunk)+1 блоков — раньше ceil давал сдвиг таблицы.
  const gt = require('../server/godottext');
  const zlibM = require('zlib');
  if (typeof gt.rsrcToRscc === 'function' && typeof gt.rsccToRsrc === 'function' && typeof zlibM.zstdCompressSync === 'function') {
    const u32 = (v) => { const b = Buffer.alloc(4); b.writeUInt32LE(v >>> 0, 0); return b; };
    const u64 = (v) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(v), 0); return b; };
    const rstr = (x) => { const b = Buffer.from(x, 'utf8'); return Buffer.concat([u32(b.length + 1), b, Buffer.from([0])]); };
    function buildRsrcPacked(payloadBytes) {
      const type = 'FontFile', names = ['data'];
      const vPacked = Buffer.concat([u32(31), u32(payloadBytes.length), payloadBytes, Buffer.alloc((4 - (payloadBytes.length % 4)) % 4)]);
      const body = Buffer.concat([rstr(type), u32(1), u32(0), vPacked]);
      const head = Buffer.concat([Buffer.from('RSRC', 'latin1'), u32(0), u32(0), u32(4), u32(7), u32(6),
        rstr(type), u64(0), u32(3), u64(1), Buffer.alloc(11 * 4),
        u32(names.length), ...names.map(rstr), u32(0), u32(1), rstr('local://' + type)]);
      const ofsPos = head.length;
      const headWithOfs = Buffer.concat([head, u64(0)]);
      const resOffset = headWithOfs.length;
      const buf = Buffer.from(Buffer.concat([headWithOfs, body]));
      buf.writeBigUInt64LE(BigInt(resOffset), ofsPos);
      return buf;
    }
    // Подбираем длину данных так, чтобы payload (buf.slice(4)) был кратен 4096.
    let rsrc = null;
    for (let n = 1000; n < 20000; n++) {
      const cand = buildRsrcPacked(Buffer.alloc(n, 0x41));
      if ((cand.length - 4) % 4096 === 0) { rsrc = cand; break; }
    }
    assert.ok(rsrc, 'синтетика: найден размер RSRC, кратный 4096');
    const rscc = gt.rsrcToRscc(rsrc, { f1: 2, chunkSize: 4096 });
    const back = gt.rsccToRsrc(rscc);
    assert.ok(back.equals(rsrc), 'RSCC 4096-кратный: rsrc совпал после round-trip (' + back.length + ' vs ' + rsrc.length + ')');
  }

  // 12. rpa: RPA-3.0 prefix — данные = prefix + архив с off+len(prefix).
  const { readRpa } = require('../server/rpa');
  {
    const full = Buffer.from('0123456789ABCDEFREST-OF-THE-FILE-DATA', 'latin1');
    const prefix = full.slice(0, 16);
    const archived = full.slice(16); // в архиве лежит data[start_len:]
    const key = 0x12345678;
    const off = 64;
    const idxOff0 = off + archived.length;
    const header0 = 'RPA-3.0 ' + idxOff0.toString(16).padStart(8, '0') + ' ' + key.toString(16).padStart(8, '0') + '\n';
    const header = Buffer.from(header0, 'latin1');
    const pad = Buffer.alloc(off - header.length);
    const intLE = (v) => { const b = Buffer.alloc(4); b.writeInt32LE(v | 0, 0); return Buffer.concat([Buffer.from([0x4a]), b]); };
    const bytesP = Buffer.concat([Buffer.from([0x43, prefix.length]), prefix]); // SHORT_BINBYTES
    const tuple3 = Buffer.concat([intLE((off ^ key) | 0), intLE((full.length ^ key) | 0), bytesP, Buffer.from([0x87])]);
    const idx = Buffer.concat([
      Buffer.from([0x80, 0x02, 0x7d]),
      Buffer.from([0x58]), intLE(4).slice(1), Buffer.from('name', 'latin1'),
      Buffer.from([0x5d, 0x28]), tuple3, Buffer.from([0x65, 0x73, 0x2e])
    ]);
    const buf = Buffer.concat([header, pad, archived, zlibM.deflateSync(idx)]);
    // проверяем, что индекс действительно на idxOff0
    assert.strictEqual(header.length + pad.length + archived.length, idxOff0);
    fs.writeFileSync(P('test.rpa'), buf);
    const ra = readRpa(P('test.rpa'));
    assert.ok(ra && ra.names().includes('name'), 'RPA: индекс разобран');
    const got = ra.read('name');
    assert.ok(got && got.equals(full), 'RPA-3.0 prefix: данные = prefix + архив (off+len(prefix)): ' + (got ? JSON.stringify(got.toString('latin1')) : got));
  }

  // 13. batch.js/background.js: мёртвый дубль и мёртвая ветка убраны (статика).
  const batchSrc = fs.readFileSync(path.join(__dirname, '..', 'server', 'batch.js'), 'utf8');
  assert.ok(!/if \(cancelled\(\)\) return;\s*if \(cancelled\(\)\) return;/.test(batchSrc), 'batch: нет двойного cancelled()');
  const bgSrc = fs.readFileSync(path.join(__dirname, '..', 'server', 'background.js'), 'utf8');
  assert.ok(!/const mime = sniffed \|\|/.test(bgSrc), 'background: мёртвая переменная mime убрана');

  console.log('audit-fixes-087.test.js: ok');
})().catch((e) => { console.error(e); process.exit(1); });
