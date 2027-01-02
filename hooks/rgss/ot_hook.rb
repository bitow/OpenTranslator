# -*- coding: utf-8 -*-
# ============================================================
# OpenTranslator — хук для RPG Maker XP/VX/VXAce (RGSS).
#
# Загрузка: как у оригинала — preload-скрипт плеера mkxp
# (mkxp.json: preloadScript: ["_OtScripts/ot_hook.rb"]).
# Для нативного Game.exe без mkxp хук не загружается (нужен DLL) —
# тогда работает авто-импорт документа перевода и кэш моста.
#
# Шов: Game_Message#add (RGSS1/2/3) — через него идут все реплики.
# Monkey patch через alias (Ruby-стиль оригинала, как в
# _OtScripts/monkey_patch_puts.rb у оригинального Ot).
#
# Мост: синхронный POST в http://127.0.0.1:<порт>/api/game/translate
# через net/http (стандартная Ruby, есть в mkxp и в RGSS-рантайме).
# exe игры: ENV['OT_GAME_EXE'] (ставит launch.js) или argv.
#
#  (6b) — фон/параллакс игрового окна: ЛИМИТ, НЕ РЕАЛИЗОВАНО.
# MV/MZ-хук рисует CSS-слои под канвасом (DOM/CSS/backdrop-filter есть в
# NW.js), а mkxp-z выводит кадр через OpenGL/SDL без DOM и CSS-фильтров.
# Env OT_BG_CONFIG/OT_BG_IMAGE в процесс игры приходит (launchGame
# extraEnv), но Ruby-хук его не применяет: честный эквивалент — нативный
# Sprite-слой под сценой (z-index ниже всех окон) + свой blur-шейдер, это
# отдельный шов вне  (фокус — MV/MZ). См. PARITY.md.
# ============================================================

begin
  File.open(File.join(Dir.pwd, 'ot_hook_boot.txt'), 'a') { |f| f.puts("#{Time.now.to_f} script started, pwd=#{Dir.pwd}, argv=#{ARGV.inspect}, locale=#{ENV['OT_FORCE_LOCALE']}") }
rescue StandardError
end

require 'net/http'
require 'json'
require 'uri'
begin
  require 'timeout'
rescue LoadError
end

# ============================================================
# 0.91: совместимость RGSS1/2 с mkxp-z — Win32API-заглушка для
# RGSS-библиотек (RGSS104E.dll / RGSS202E.dll / RGSS301.dll).
#
# Некоторые игры (например, скрипт «Audio Extra (fixed)» в RPG Maker XP)
# во время загрузки делают:
#   lib = строка Library из Game.ini  # "RGSS104E.dll"
#   Win32API.new(lib, 'RGSSGetRTPPath', 'L', 'L')
#   Win32API.new(lib, 'RGSSGetPathWithRTP', 'L', 'P')
# mkxp-z не загружает нативные RGSS-библиотеки (это независимый плеер),
# поэтому Win32API.new падает с RuntimeError «Failed loading RGSS104E.dll»,
# и игра останавливается на диалоге ошибки, хотя хук уже отправлен.
# Заглушка возвращает безопасные значения: путь RTP не найден (0), путь
# с RTP — пустая строка. Пути RTP mkxp-z берёт из mkxp.json (RTP),
# которые installRgssHook прописывает сам.
# ============================================================
module OtWin32Compat
  RGSS_DLL_RE = /\ARGSS(?:104|202|301)[A-Za-z]?\.dll\z/i
  class Dummy
    def initialize(func, ret)
      @func = func.to_s
      @ret = ret.to_s
    end
    def call(*_args)
      case @func
      when 'RGSSGetRTPPath' then 0
      when 'RGSSGetPathWithRTP' then ''
      when 'RGSSGetRTPFolder' then ''
      else
        @ret.strip.downcase == 'p' ? '' : 0
      end
    end
  end
  def self.install
    return true if @installed
    return false unless Object.const_defined?(:Win32API, false)
    klass = Object.const_get(:Win32API)
    return true unless klass.respond_to?(:new)
    orig = klass.method(:new)
    klass.define_singleton_method(:new) do |dll, func, *rest|
      if dll.to_s =~ OtWin32Compat::RGSS_DLL_RE
        OtWin32Compat::Dummy.new(func, rest.last)
      else
        orig.call(dll, func, *rest)
      end
    end
    @installed = true
    begin
      File.open(File.join(Dir.pwd, 'ot_hook_boot.txt'), 'a') { |f| f.puts("#{Time.now.to_f} win32api: RGSS DLL shim installed") }
    rescue StandardError
    end
    true
  rescue StandardError => e
    begin
      File.open(File.join(Dir.pwd, 'ot_hook_boot.txt'), 'a') { |f| f.puts("#{Time.now.to_f} win32api shim error: #{e.class}: #{e.message}") }
    rescue StandardError
    end
    false
  end
end
OtWin32Compat.install
# Win32API может появиться позже (некоторые сборки mkxp-z создают класс
# после preload) — короткий фоновый поток добьёт установку до старта Main.
unless defined?(OtWin32Compat) && OtWin32Compat.instance_variable_get(:@installed)
  begin
    Thread.new do
      20.times do
        break if OtWin32Compat.install
        sleep 0.05
      end
    end
  rescue StandardError
  end
end

# ============================================================
# 0.91: совместимость со старыми играми, определяющими движок по
# RUBY_VERSION. Классические скрипты (Zeus Lights & Shadows и др.) пишут:
#   RPG_VERSION = RUBY_VERSION == '1.8.1' ? (defined?(Hangup) ? :xp : :vx) : :vxace
# Под mkxp-z Ruby 3.1.3 это всегда :vxace → XP-игра идёт по VX Ace-ветке
# (alias create_weather → NameError у Spriteset_Map).
# Не подменяем константу целиком (сломались бы проверки >= '1.9'):
# делаем строку-наследник, у которой == / =~ считают себя «1.8.1» только
# для RGSS1/2 (XP/VX). to_s/сравнения остаются 3.1.3.
# ============================================================
module OtRubyCompat
  def self.detect_rgss_version
    return 3 if File.exist?(File.join('Data', 'Scripts.rvdata2'))
    return 2 if File.exist?(File.join('Data', 'Scripts.rvdata'))
    return 1 if File.exist?(File.join('Data', 'Scripts.rxdata'))
    0
  rescue StandardError
    0
  end

  def self.classic?
    @classic == true
  end

  def self.install(ver)
    return unless ver == 1 || ver == 2
    return if @installed
    cur = Object.const_get(:RUBY_VERSION) rescue nil
    return unless cur.is_a?(String)
    klass = Class.new(String) do
      def ==(other)
        return true if other.to_s == '1.8.1' && OtRubyCompat.classic?
        super
      end
      alias eql? ==
      def =~(re)
        return 0 if re.to_s =~ /1\.8/ && OtRubyCompat.classic?
        super
      end
    end
    @classic = true
    @installed = true
    Object.send(:remove_const, :RUBY_VERSION)
    Object.const_set(:RUBY_VERSION, klass.new(cur))
    # Скрипты различают XP/VX через defined?(Hangup) при Ruby 1.8.1:
    #   RUBY_VERSION == '1.8.1' ? (defined?(Hangup) ? :xp : :vx) : :vxace
    # В mkxp-z для RGSS1 класс Hangup не определён до загрузки скриптов —
    # добавляем заглушку, иначе XP-игра выбирает VX-ветку.
    if ver == 1 && !Object.const_defined?(:Hangup, false)
      Object.const_set(:Hangup, Class.new(Exception))
    end
    # 0.91: RGSS1/2-скрипты написаны под Ruby 1.8.1, где у Object были
    # алиасы type/id и taint-семейство; в Ruby 3.1 их нет. Известный пример:
    # Caterpillar (XP) вызывает `@move_list[i].type` на nil — в 1.8.1 это
    # NilClass, в 3.1 NoMethodError. Возвращаем совместимые алиасы только для
    # классических движков (RGSS1/RGSS2).
    begin
      Object.class_eval do
        unless method_defined?(:type)
          def type
            self.class
          end
        end
        unless method_defined?(:id)
          def id
            object_id
          end
        end
        unless method_defined?(:taint)
          def taint; self; end
          def untaint; self; end
          def tainted?; false; end
          def trust; self; end
          def untrust; self; end
          def untrusted?; false; end
        end
      end
      # Ruby 1.8 String#each итерировал по строкам (1.9+ удалён).
      String.class_eval do
        unless method_defined?(:each)
          def each(&blk)
            return to_enum(:each_line) unless block_given?
            each_line(&blk)
          end
        end
      end
    rescue StandardError
    end
    begin
      File.open(File.join(Dir.pwd, 'ot_hook_boot.txt'), 'a') { |f| f.puts("#{Time.now.to_f} ruby-compat: RUBY_VERSION reports 1.8.1 (rgss#{ver}, real #{cur})") }
    rescue StandardError
    end
  rescue StandardError
  end
end
begin
  OtRubyCompat.install(OtRubyCompat.detect_rgss_version)
rescue StandardError
end

module OpenTranslatorBridge
  # 0.87-фикс (аудит): прямой запуск без env — bridge и токен из
  # ot_hook_config.json (_OtScripts, пишет installRgssHook): иначе при
  # нестандартном порте хук стучался в 37883, а после верификации хука сервер
  # отвечал прямому запуску 403.
  _ot_cfg0 = nil
  begin
    _ot_cp0 = File.join(File.dirname(__FILE__), 'ot_hook_config.json')
    _ot_cfg0 = JSON.parse(File.read(_ot_cp0)) if File.file?(_ot_cp0)
  rescue StandardError
    _ot_cfg0 = nil
  end
  _ot_envb0 = ENV['OT_BRIDGE'].to_s
  _ot_cfgb0 = (_ot_cfg0 && _ot_cfg0['bridge'].to_s =~ %r{\Ahttp://127\.0\.0\.1:[0-9]+\z}) ? _ot_cfg0['bridge'].to_s : ''
  BRIDGE = (!_ot_envb0.empty? ? _ot_envb0 : (!_ot_cfgb0.empty? ? _ot_cfgb0 : 'http://127.0.0.1:37883'))
  GAME_EXE = ENV['OT_GAME_EXE'] || (ARGV[0] || '')
  # 0.87/T-05: токен моста (env OT_HOOK_TOKEN от launch) — заголовок X-OT-Hook.
  _ot_envt0 = ENV['OT_HOOK_TOKEN'].to_s
  _ot_cfgt0 = (_ot_cfg0 && _ot_cfg0['hookToken']) ? _ot_cfg0['hookToken'].to_s : ''
  HOOK_TOKEN = (!_ot_envt0.empty? ? _ot_envt0 : _ot_cfgt0)

  # Заголовки запроса к мосту: X-OT-Hook (0.87/T-05), X-OT-Ts (epoch мс) и
  # X-OT-Nonce (случайный hex ≥16, 0.90) — на всех запросах к мосту.
  def self.ot_nonce
    s = ''
    32.times { s << '0123456789abcdef'[rand(16), 1] }
    s
  end
  def self.hook_headers(h)
    out = {}
    out.update(h) if h
    out['X-OT-Hook'] = HOOK_TOKEN unless HOOK_TOKEN.empty?
    out['X-OT-Ts'] = (Time.now.to_f * 1000).to_i.to_s
    out['X-OT-Nonce'] = ot_nonce
    out
  end
  #  — эмуляция JA-локали: сервер ставит env OT_FORCE_LOCALE=ja
  # и LANG=ja_JP.UTF-8 при запуске mkxp-z (server/locale.js → launchGame
  # extraEnv). Хук читает флаг и логирует его (доказательство, что шов
  # доехал до процесса игры); LANG задаёт кодировку Ruby/mkxp-z для
  # JA-игр (region-гейты и Text-обработка видят японскую локаль).
  FORCE_LOCALE = (ENV['OT_FORCE_LOCALE'] || '').to_s
  #  — оверлей-«плашка»: env-флаг OT_OVERLAY=1 ставит сервер при
  # запуске mkxp-z. Хук шлёт последнюю переведённую строку на
  # /api/overlay/push (отдельный поток — не тормозит Game_Message#add).
  # Окно public/overlay.html опрашивает /api/overlay/last. Стратегия —
  # hooks/overlay/README.md.
  OVERLAY_ON = (ENV['OT_OVERLAY'] || '').to_s == '1'
  # Fallback: если сервер не поставил LANG (старый сервер, ручной запуск),
  # ставим сами — ENV['LANG'] читается Ruby/mkxp-z при старте потока.
  if FORCE_LOCALE == 'ja' && ENV['LANG'].to_s.empty?
    begin; ENV['LANG'] = 'ja_JP.UTF-8'; rescue StandardError; end
  end
  CACHE = {}
  # 0.87: кэп кэша хука (R-04) — FIFO-вытеснение старых ключей.
  CACHE_MAX = 10000
  CACHE_KEYS = []
  # 0.91 (B2): реестр уже выданных переводов — готовый перевод (например,
  # подставленный в список команд/окно) не должен уходить в переводчик снова,
  # иначе [RU] New Game → [RU] [RU] New Game (RGSS-хук, как MV/MZ).
  TR_OUTPUTS = {}
  TR_OUT_KEYS = []
  TR_OUT_MAX = 20000
  def self.tr_output_add(src, dst)
    return if dst.nil? || dst.empty? || dst == src
    s = dst.to_s
    return if TR_OUTPUTS.key?(s)
    TR_OUTPUTS[s] = src
    TR_OUT_KEYS << s
    while TR_OUT_KEYS.size > TR_OUT_MAX
      old = TR_OUT_KEYS.shift
      TR_OUTPUTS.delete(old) if old
    end
  end
  def self.tr_output?(text)
    !text.nil? && TR_OUTPUTS.key?(text.to_s)
  end
  def self.cache_set(key, val)
    unless CACHE.key?(key)
      CACHE_KEYS << key
      while CACHE_KEYS.size > CACHE_MAX
        old = CACHE_KEYS.shift
        CACHE.delete(old) if old
      end
    end
    self.tr_output_add(key, val)
    CACHE[key] = val
  end
  LAST_TEXT = ['']   # последняя переведённая строка (для copy-line маппера)

  # ============================================================
  # 0.90: асинхронная очередь перевода (F-01/F-08).
  # Главный поток (translate/draw_item/refresh) в сеть НЕ ходит: только
  # CACHE + негативный TTL FAIL_UNTIL (2–3 с). Промах → массив-очередь под
  # Mutex; ОДИН фоновый воркер-поток: dedupe INFLIGHT, Net::HTTP open 1 /
  # read 2, успех → CACHE + DONE (главный поток применит в update/refresh
  # окна и вызовет refresh один раз), ошибка → FAIL_UNTIL[text] = now + 3.
  # Ruby 1.8 совместимо (без новых конструкций).
  # ============================================================
  FAIL_UNTIL = {}
  FAIL_TTL = 3.0
  TR_QUEUE = []
  TR_QUEUED = {}
  INFLIGHT = {}
  DONE = {}
  # 0.92: общий признак «в кэш пришёл новый перевод» — окна, рисующие текст
  # через Window_Base#draw_text (квесты, навыки, статус, сохранение/загрузка,
  # настройки), перерисовываются из update и подхватывают перевод.
  # 0.93 (RT-02): поколение переводов. Раньше GENERIC_DIRTY сбрасывался только
  # при пустом DONE (а DONE чистят лишь message/help/choice), из-за чего после
  # первого перевода любого окна все окна перерисовывались ~4 раза/с бесконечно.
  # Теперь окно сверяет поколение и обновляется один раз на пачку переводов.
  GENERIC_GEN = [0]
  GENERIC_DIRTY = [false]
  TR_MUTEX = begin
    Mutex.new
  rescue StandardError
    nil
  end

  def self.tr_locked
    if TR_MUTEX
      TR_MUTEX.synchronize { yield }
    else
      yield
    end
  end

  def self.fail_active?(text)
    fu = FAIL_UNTIL[text]
    return false unless fu
    if fu > Time.now.to_f
      true
    else
      FAIL_UNTIL.delete(text)
      false
    end
  end

  def self.enqueue_translate(text, prio)
    return false if text.nil? || text.empty?
    return false if CACHE[text]
    return false if tr_output?(text)
    queued = false
    tr_locked do
      unless INFLIGHT[text] || TR_QUEUED[text]
        TR_QUEUED[text] = true
        if prio
          TR_QUEUE.unshift(text)
        else
          TR_QUEUE << text
        end
        queued = true
      end
    end
    translate_worker_start if queued
    queued
  end

  def self.translate_worker_start
    th = @translate_worker
    return th if th && th.alive?
    @translate_worker = Thread.new { translate_worker_loop }
  rescue StandardError
    @translate_worker = nil
  end

  # HTTP-перевод строки (вызывается ТОЛЬКО из фонового воркера).
  # nil — ошибка/недоступный мост (негативный TTL ставит воркер).
  def self.translate_http(text)
    begin
      uri = URI.parse(BRIDGE + '/api/game/translate')
      http = Net::HTTP.new(uri.host, uri.port)
      # 0.90: короткие тайм-ауты воркера — open 1 / read 2 с.
      http.open_timeout = 1
      http.read_timeout = 2
      req = Net::HTTP::Post.new(uri.request_uri, hook_headers({ 'Content-Type' => 'application/json' }))
      req.body = JSON.generate({ 'text' => text, 'gameExe' => GAME_EXE })
      res = http.request(req)
      return nil unless res && res.code.to_s == '200'
      out = JSON.parse(res.body.to_s)
      return nil if out.nil? || out['error']
      dst = out['translated']
      return nil unless dst && !dst.to_s.empty?
      dst.to_s
    rescue StandardError => e
      OpenTranslatorBridge.log('translate error: ' + e.class.to_s + ' ' + e.message)
      nil
    end
  end

  def self.translate_worker_loop
    loop do
      text = nil
      tr_locked do
        if TR_QUEUE.length > 0
          text = TR_QUEUE.shift
          if text
            TR_QUEUED.delete(text)
            INFLIGHT[text] = true
          end
        end
      end
      if text.nil?
        sleep 0.05
        next
      end
      dst = nil
      begin
        dst = translate_http(text)
      rescue StandardError
        dst = nil
      end
      tr_locked do
        INFLIGHT.delete(text)
        if dst
          cache_set(text, dst) unless CACHE[text]
          DONE[text] = true
          GENERIC_GEN[0] += 1
          GENERIC_DIRTY[0] = true
          FAIL_UNTIL.delete(text)
          DONE.clear if DONE.size > 500
        else
          # 0.90: ошибка — только негативный TTL (не кэшируем навсегда).
          FAIL_UNTIL[text] = Time.now.to_f + FAIL_TTL
          FAIL_UNTIL.clear if FAIL_UNTIL.size > 1000
        end
      end
    end
  end

  def self.translate(text)
    return text if text.nil? || text.empty?
    # 0.91 (B2): это уже выданный перевод — возвращаем как есть.
    return text if tr_output?(text)
    cached = CACHE[text]
    if cached
      overlay_push(cached)
      LAST_TEXT[0] = cached
      return cached
    end
    # 0.90: промах — в фоновую очередь (приоритет — голова), оригинал сразу.
    enqueue_translate(text, true) unless fail_active?(text)
    overlay_push(text)
    LAST_TEXT[0] = text
    text
  end

  # Действия маппера (клавиши перехватывает OpenTranslatorKeys ниже):
  # overlay-toggle — POST /api/overlay/toggle; copy-line — последняя строка
  # в буфер обмена (clip.exe, UTF-16LE); translate-retry — сброс кэша хука.
  def self.overlay_toggle()
    begin
      uri = URI.parse(BRIDGE + '/api/overlay/toggle')
      http = Net::HTTP.new(uri.host, uri.port)
      # 0.87: короткие тайм-ауты (R-03) — действие маппера не должно морозить игру.
      http.open_timeout = 1
      http.read_timeout = 2
      http.request(Net::HTTP::Post.new(uri.request_uri, hook_headers({ 'Content-Type' => 'application/json' })))
    rescue StandardError => e
      OpenTranslatorBridge.log('overlay_toggle error: ' + e.message)
    end
  end

  def self.copy_last()
    t = LAST_TEXT[0].to_s
    return false if t.empty?
    begin
      # 0.87: тайм-аут 2 с (R-05) — зависший clip.exe не вешает игру.
      copy_blk = lambda { IO.popen('clip', 'wb') { |io| io.write(t.encode('UTF-16LE')) } }
      if defined?(Timeout)
        Timeout.timeout(2) { copy_blk.call }
      else
        copy_blk.call
      end
      OpenTranslatorBridge.log('copy-line: ' + t.length.to_s + ' chars')
      true
    rescue StandardError => e
      OpenTranslatorBridge.log('copy-line error: ' + e.message)
      false
    end
  end

  # ============================================================
  #  — маппер контроллеров/клавиш (скелет, RGSS).
  # Включается env-флагом OT_MAPPER (ставит launch.js при
  # запуске mkxp-z). Хук тянет таблицу «действие -> клавиша/геймпад»
  # с моста (GET /api/mapper) и держит диспетчер действий + флаг
  # перевода (translate-toggle). Перехват клавиш в RGSS — TODO
  #.
  # ============================================================
  MAPPER_ON = !ENV['OT_MAPPER'].to_s.empty?
  MAPPER_TABLE = {}        # действие -> { 'key' => ..., 'gamepad' => ... }
  MAPPER_TRANSLATE_ON = [true] # флаг перевода (список — ячейка для блоков)

  def self.mapper_load()
    return {} unless MAPPER_ON
    begin
      uri = URI.parse(BRIDGE + '/api/mapper?gameExe=' + URI.encode_www_form_component(OpenTranslatorBridge::GAME_EXE.to_s)) # 0.87/T-06: профиль игры
      http = Net::HTTP.new(uri.host, uri.port)
      http.open_timeout = 1
      http.read_timeout = 2
      req = Net::HTTP::Get.new(uri.request_uri, hook_headers({}))
      res = http.request(req)
      out = JSON.parse(res.body)
      out['mappings'] || {}
    rescue StandardError => e
      OpenTranslatorBridge.log('mapper_load error: ' + e.message)
      {}
    end
  end

  def self.mapper_run(name)
    return false unless MAPPER_ON
    case name.to_s
    when 'translate-toggle'
      MAPPER_TRANSLATE_ON[0] = !MAPPER_TRANSLATE_ON[0]
      OpenTranslatorBridge.log('mapper: translate-toggle -> ' + (MAPPER_TRANSLATE_ON[0] ? 'on' : 'off'))
    when 'translate-retry'
      CACHE.clear
      CACHE_KEYS.clear
      OpenTranslatorBridge.log('mapper: translate-retry (кэш хука сброшен)')
    when 'copy-line'
      copy_last()
    when 'overlay-toggle'
      overlay_toggle()
    when 'next-line'
      # обрабатывается в OpenTranslatorKeys: привязанная клавиша нажимает :C
    end
    true
  end

  def self.hello()
    begin
      uri = URI.parse(BRIDGE + '/api/hook/hello')
      http = Net::HTTP.new(uri.host, uri.port)
      http.open_timeout = 1
      http.read_timeout = 2
      req = Net::HTTP::Post.new(uri.request_uri, hook_headers({ 'Content-Type' => 'application/json' }))
      req.body = JSON.generate({
        'exe' => GAME_EXE,
        'version' => '0.93',
        'info' => { 'stage' => 'boot', 'via' => 'rgss-ruby-hook', 'rversion' => RUBY_VERSION, 'version' => '0.93' }
      })
      res = http.request(req)
      @hello_sent = true if res && res.code.to_s == '200'
    rescue StandardError => e
      OpenTranslatorBridge.log('hello error: ' + e.message)
    end
  end

  def self.hello_sent?()
    @hello_sent ? true : false
  end

  # 0.91: сигнал «игра действительно готова» (скрипты загрузились, классы
  # Game_Message/Window_Message найдены и пропатчены). Отдельно от hello:
  # hello уходит из preload ещё до загрузки скриптов игры, поэтому для XP/VX
  # с ошибкой скрипта он есть, а готовности нет.
  def self.ready(labels)
    return true if @ready_sent
    begin
      uri = URI.parse(BRIDGE + '/api/hook/ready')
      http = Net::HTTP.new(uri.host, uri.port)
      http.open_timeout = 1
      http.read_timeout = 2
      req = Net::HTTP::Post.new(uri.request_uri, hook_headers({ 'Content-Type' => 'application/json' }))
      req.body = JSON.generate({
        'exe' => GAME_EXE,
        'version' => '0.93',
        'engine' => 'rgss',
        'info' => { 'stage' => 'patched', 'labels' => labels.to_s[0, 500], 'rversion' => RUBY_VERSION, 'version' => '0.93' }
      })
      res = http.request(req)
      @ready_sent = true if res && res.code.to_s == '200'
    rescue StandardError => e
      OpenTranslatorBridge.log('ready error: ' + e.message)
    end
    @ready_sent ? true : false
  end

  def self.ready_sent?()
    @ready_sent ? true : false
  end

  # 0.91: ready отправляется не в момент патча классов, а когда главный цикл
  # игры реально пошёл (Graphics.frame_count растёт). Так ошибка скрипта или
  # модалка на загрузке не даёт ложного ready=true.
  def self.start_ready_watch(labels)
    return true if @ready_watch_started
    @ready_watch_started = true
    Thread.new do
      begin
        f0 = nil
        300.times do
          if Object.const_defined?(:Graphics, false)
            g = Object.const_get(:Graphics)
            if g.respond_to?(:frame_count)
              fc = g.frame_count.to_i
              # 0.91: главный цикл игры идёт только когда задан $scene
              # (диалог ошибки скрипта рисуется mkxp-z, но $scene остаётся nil).
              sc = begin
                (defined?($scene) && $scene) ? $scene : nil
              rescue Exception
                nil
              end
              if sc.nil?
                f0 = nil
              elsif f0.nil?
                f0 = fc
              elsif fc > f0
                ready(labels)
                break
              end
            end
          end
          sleep 0.2
        end
      rescue StandardError
      end
    end
    true
  end

  # : последняя переведённая строка в оверлей-«плашку».
  # 0.87 (R-02): ОДИН фоновый поток-воркер + ячейка «последняя строка»
  # вместо Thread.new на каждый вызов: лавины потоков нет, порядок
  # «последняя строка побеждает» сохраняется. Fire-and-forget.
  OVERLAY_PENDING = [nil]   # последняя строка, ждущая отправки
  # 0.90: поколение/seq ячейки оверлея — поздний перевод старой строки не
  # перезаписывает свежую (F-13).
  OVERLAY_PENDING_SEQ = [0]
  OVERLAY_SEQ = [0]
  OVERLAY_LAST = [nil]
  OVERLAY_SENT_SEQ = [0]
  OVERLAY_MUTEX = begin
    Mutex.new
  rescue StandardError
    nil
  end

  def self.overlay_pending_set(text, seq)
    if OVERLAY_MUTEX
      OVERLAY_MUTEX.synchronize { OVERLAY_PENDING[0] = text; OVERLAY_PENDING_SEQ[0] = seq }
    else
      OVERLAY_PENDING[0] = text
      OVERLAY_PENDING_SEQ[0] = seq
    end
  end

  def self.overlay_pending_take
    if OVERLAY_MUTEX
      OVERLAY_MUTEX.synchronize do
        t = OVERLAY_PENDING[0]
        s = OVERLAY_PENDING_SEQ[0]
        OVERLAY_PENDING[0] = nil
        OVERLAY_PENDING_SEQ[0] = 0
        t.nil? ? nil : [t, s]
      end
    else
      t = OVERLAY_PENDING[0]
      s = OVERLAY_PENDING_SEQ[0]
      OVERLAY_PENDING[0] = nil
      OVERLAY_PENDING_SEQ[0] = 0
      t.nil? ? nil : [t, s]
    end
  end

  def self.overlay_worker_loop
    loop do
      item = overlay_pending_take
      if item.nil?
        sleep 0.05
        next
      end
      text = item[0]
      seq = item[1].to_i
      next if seq < OVERLAY_SENT_SEQ[0]
      OVERLAY_SENT_SEQ[0] = seq
      begin
        uri = URI.parse(BRIDGE + '/api/overlay/push')
        http = Net::HTTP.new(uri.host, uri.port)
        http.open_timeout = 2
        http.read_timeout = 3
        req = Net::HTTP::Post.new(uri.request_uri, hook_headers({ 'Content-Type' => 'application/json' }))
        req.body = JSON.generate({ 'text' => text, 'gameExe' => GAME_EXE })
        http.request(req)
      rescue StandardError
        nil # оверлей не критичен для диалога
      end
    end
  end

  def self.overlay_worker_start
    th = @overlay_worker
    return th if th && th.alive?
    @overlay_worker = Thread.new { overlay_worker_loop }
  rescue StandardError
    @overlay_worker = nil
  end

  def self.overlay_push(text)
    return unless OVERLAY_ON
    return if text.nil? || text.to_s.empty?
    t = text.to_s
    OVERLAY_SEQ[0] += 1
    seq = OVERLAY_SEQ[0]
    return if OVERLAY_LAST[0] == t
    OVERLAY_LAST[0] = t
    if @overlay_worker.nil? || !@overlay_worker.alive?
      overlay_worker_start
    end
    overlay_pending_set(t, seq)
    nil
  end

  def self.log(msg)
    begin
      File.open(File.join(Dir.pwd, 'ot_hook_boot.txt'), 'a') { |f| f.puts("#{Time.now.to_f} #{msg}") }
    rescue StandardError
    end
  end
end

# ============================================================
#  — живая смена масштаба шрифта (RGSS/mkxp-z), без перезапуска.
#
# mkxp-z читает fontScale из mkxp.json только на старте (влияет на ppem
# в SharedFontState::getFont), поэтому в рантайме масштабируем на уровне
# Ruby: фоновый поток опрашивает GET /api/game/font?gameExe=, а обёртки
# Bitmap#draw_text и Bitmap#text_size временно подставляют размер
# шрифта base * (target / initial). Font#size, который видит игра, при
# этом не меняется — как и у нативного fontScale mkxp-z. При 100%
# (factor == 1) обёртки выходят сразу (fast-path). Смена семейства =
# другой TTF в Fonts/ (файл копируется при запуске) — пишем в лог,
# применится после перезапуска.
# ============================================================
module OpenTranslatorLiveFont
  @factor = 1.0
  @base_pct = nil
  @pct = nil
  @family = nil
  @installed = false

  def self.base_pct
    return @base_pct if @base_pct
    p = (ENV['OT_FONT_SCALE'] || '').to_i
    if p < 50 || p > 200
      p = 0
      begin
        j = JSON.parse(File.read(File.join(Dir.pwd, 'mkxp.json')))
        p = (j['fontScale'].to_f * 100).round if j && j['fontScale']
      rescue StandardError
        p = 0
      end
    end
    p = 100 if p < 50 || p > 200
    @base_pct = p
  end

  def self.factor
    @factor || 1.0
  end

  # Активен ли рантайм-масштаб (отличается от масштаба запуска).
  def self.active?
    f = @factor || 1.0
    (f - 1.0).abs > 0.0001
  end

  def self.set_pct(pct)
    return false unless pct >= 50 && pct <= 200
    old = @pct || base_pct
    @pct = pct
    @factor = pct.to_f / base_pct.to_f
    if pct != old
      OpenTranslatorBridge.log('live-font: scale ' + old.to_s + '% -> ' + pct.to_s + '%')
    end
    true
  end

  # Временно подменить размер шрифта битмапа на масштабированный и вернуть
  # исходный после блока (ошибка не должна ронять отрисовку).
  def self.with_scaled(bitmap)
    font = nil
    orig = nil
    changed = false
    begin
      font = bitmap.font
      orig = font.size
      scaled = (orig * factor).round
      scaled = 6 if scaled < 6
      scaled = 96 if scaled > 96
      if scaled != orig
        font.size = scaled
        changed = true
      end
    rescue StandardError
      changed = false
    end
    begin
      yield
    ensure
      if changed
        begin
          font.size = orig
        rescue StandardError
        end
      end
    end
  end

  def self.install!
    return true if @installed
    return false unless Object.const_defined?(:Bitmap, false)
    bmp = Object.const_get(:Bitmap)
    if bmp.method_defined?(:draw_text) || bmp.private_method_defined?(:draw_text)
      bmp.class_eval do
        unless method_defined?(:__ot_orig_draw_text) || private_method_defined?(:__ot_orig_draw_text)
          alias_method :__ot_orig_draw_text, :draw_text
        end
        define_method(:draw_text) do |*args|
          if OpenTranslatorLiveFont.active?
            OpenTranslatorLiveFont.with_scaled(self) { __ot_orig_draw_text(*args) }
          else
            __ot_orig_draw_text(*args)
          end
        end
      end
    end
    if bmp.method_defined?(:text_size) || bmp.private_method_defined?(:text_size)
      bmp.class_eval do
        unless method_defined?(:__ot_orig_text_size) || private_method_defined?(:__ot_orig_text_size)
          alias_method :__ot_orig_text_size, :text_size
        end
        define_method(:text_size) do |*args|
          if OpenTranslatorLiveFont.active?
            OpenTranslatorLiveFont.with_scaled(self) { __ot_orig_text_size(*args) }
          else
            __ot_orig_text_size(*args)
          end
        end
      end
    end
    @installed = true
    OpenTranslatorBridge.log('live-font: Bitmap#draw_text/#text_size patched (base=' + base_pct.to_s + '%)')
    true
  rescue StandardError => e
    OpenTranslatorBridge.log('live-font install error: ' + e.message)
    false
  end

  def self.poll_once
    uri = URI.parse(OpenTranslatorBridge::BRIDGE + '/api/game/font?gameExe=' +
      URI.encode_www_form_component(OpenTranslatorBridge::GAME_EXE.to_s))
    http = Net::HTTP.new(uri.host, uri.port)
    http.open_timeout = 2
    http.read_timeout = 3
    hreq = Net::HTTP::Get.new(uri.request_uri, OpenTranslatorBridge.hook_headers({}))
    res = http.request(hreq)
    return unless res && res.code.to_s == '200'
    out = JSON.parse(res.body)
    pct = out['fontScale'].to_i
    set_pct(pct) if pct >= 50 && pct <= 200
    fam = out['fontFamily'].to_s
    if !@family.nil? && fam != @family
      OpenTranslatorBridge.log('live-font: family ' + @family + ' -> ' + fam +
        ' (TTF в Fonts/ меняется при запуске; нужен перезапуск)')
    end
    @family = fam
  rescue StandardError
    nil
  end

  def self.start
    Thread.new do
      loop do
        begin
          install! unless @installed
          poll_once
        rescue StandardError
        end
        sleep 0.4
      end
    end
  end
end

# ============================================================
# Перехват клавиш маппера в RGSS: Input.trigger? (RGSS1/2/3) — патч
# поверх оригинального метода. Действие next-line: привязанная клавиша
# нажимает :C (продвижение диалога); translate-toggle / translate-retry /
# copy-line / overlay-toggle срабатывают по фронту нажатия своей клавиши.
# ============================================================
module OpenTranslatorKeys
  # KeyboardEvent.code (UI маппера) -> символ клавиши RGSS.
  CODE2SYM = {
    'KeyA' => :A, 'KeyB' => :B, 'KeyC' => :C, 'KeyD' => :D, 'KeyE' => :E, 'KeyF' => :F,
    'KeyG' => :G, 'KeyH' => :H, 'KeyI' => :I, 'KeyJ' => :J, 'KeyK' => :K, 'KeyL' => :L,
    'KeyM' => :M, 'KeyN' => :N, 'KeyO' => :O, 'KeyP' => :P, 'KeyQ' => :Q, 'KeyR' => :R,
    'KeyS' => :S, 'KeyT' => :T, 'KeyU' => :U, 'KeyV' => :V, 'KeyW' => :W, 'KeyX' => :X,
    'KeyY' => :Y, 'KeyZ' => :Z,
    'Digit0' => :'0', 'Digit1' => :'1', 'Digit2' => :'2', 'Digit3' => :'3', 'Digit4' => :'4',
    'Digit5' => :'5', 'Digit6' => :'6', 'Digit7' => :'7', 'Digit8' => :'8', 'Digit9' => :'9',
    'Space' => :SPACE, 'Enter' => :ENTER, 'NumpadEnter' => :ENTER, 'Escape' => :ESC,
    'Tab' => :TAB, 'Backspace' => :BACKSPACE, 'ArrowUp' => :UP, 'ArrowDown' => :DOWN,
    'ArrowLeft' => :LEFT, 'ArrowRight' => :RIGHT, 'ShiftLeft' => :SHIFT, 'ShiftRight' => :SHIFT,
    'ControlLeft' => :CTRL, 'ControlRight' => :CTRL, 'AltLeft' => :ALT, 'AltRight' => :ALT
  }
  (1..12).each { |i| CODE2SYM["F#{i}"] = :"F#{i}" }

  # Символ RGSS для клавиши, привязанной к действию (nil — не задано).
  def self.sym_for(table, action)
    b = table[action] || table[action.to_sym]
    return nil unless b.is_a?(Hash)
    key = (b['key'] || b[:key]).to_s
    return nil if key.empty? || key.include?('+') # комбинации в RGSS-хуке не поддержаны
    CODE2SYM[key]
  end

  def self.install!()
    return true if $ot_keys_installed
    return false unless Object.const_defined?(:Input, false)
    input = Object.const_get(:Input)
    orig = input.method(:trigger?)
    input.define_singleton_method(:trigger?) do |sym|
      if OpenTranslatorBridge::MAPPER_ON
        begin
          tbl = OpenTranslatorBridge::MAPPER_TABLE
          # next-line: привязанная клавиша работает как :C (продвижение диалога)
          if sym == :C
            ks = OpenTranslatorKeys.sym_for(tbl, 'next-line')
            return true if ks && orig.call(ks)
          end
          $ot_keys_prev = {} unless $ot_keys_prev
          ['translate-toggle', 'translate-retry', 'copy-line', 'overlay-toggle'].each do |act|
            ks = OpenTranslatorKeys.sym_for(tbl, act)
            down = ks ? (orig.call(ks) ? true : false) : false
            was = $ot_keys_prev[act]
            $ot_keys_prev[act] = down
            OpenTranslatorBridge.mapper_run(act) if down && !was
          end
        rescue StandardError => e
          OpenTranslatorBridge.log('keys trigger: ' + e.message)
        end
      end
      orig.call(sym)
    end
    $ot_keys_installed = true
    OpenTranslatorBridge.log('keys: Input.trigger? patched')
    true
  rescue StandardError => e
    OpenTranslatorBridge.log('keys install error: ' + e.message)
    false
  end
end

OpenTranslatorBridge.log("postload ran, pwd=#{Dir.pwd}, ruby=#{RUBY_VERSION}, gameExe=#{OpenTranslatorBridge::GAME_EXE}, locale=#{OpenTranslatorBridge::FORCE_LOCALE}, LANG=#{ENV['LANG']}, mapper=#{OpenTranslatorBridge::MAPPER_ON ? 'on' : 'off'}")

# --- hello сразу при загрузке хука ---
# Раньше hello уходил только из OpenTranslatorPatch.finish() — после того как
# поток-ожидалка найдёт/пропатчит Window_Message. Но у части игр скрипты под
# mkxp-z не доживают до этого места:
#   * синтаксис/константы Ruby 1.8 (foo (args), TRUE/FALSE/NIL, @@var в top-level);
#   * отсутствующие DLL-расширения RGSS (copernbmcolors и пр.);
#   * Win32API-хуки, блокирующие поток (LonaRPG);
#   * свои классы диалогов вместо Window_Message (Pokemon Essentials).
# В этих случаях mkxp-z показывает блокирующий диалог ошибки/зависает, и поток
# патча больше не получает GVL — hello не уходил вовсе. Хук при этом жив и
# загружен (мы уже в его preload-коде), поэтому здороваемся сразу.
# finish() дошлёт hello повторно, только если первая попытка не удалась.
begin
  OpenTranslatorBridge.hello() unless OpenTranslatorBridge.hello_sent?
rescue StandardError
end

# --- совместимость со скриптами эпохи Ruby 1.8 ---
# В RGSS1/2 (XP/VX) игры нередко используют константы TRUE/FALSE/NIL — в
# современном Ruby их нет (NameError: uninitialized constant FALSE, как в
# The Last Demonhunter), из-за чего скрипты падают на Main и хук не успевает
# пропатчить диалог. Возвращаем алиасы (безвредно для новых игр).
begin
  Object.const_set(:TRUE, true) unless Object.const_defined?(:TRUE)
  Object.const_set(:FALSE, false) unless Object.const_defined?(:FALSE)
  Object.const_set(:NIL, nil) unless Object.const_defined?(:NIL)
rescue StandardError
end

# : тянем таблицу привязок с моста (если env-флаг OT_MAPPER
# поставлен). После определения модуля — mapper_load зовёт self.log.
begin
  OpenTranslatorBridge::MAPPER_TABLE.replace(OpenTranslatorBridge.mapper_load())
rescue StandardError
end

# --- monkey patch ---
# RGSS1/2/3 (XP/VX/VX Ace): диалоги рисует Window_Message; текст лежит в
# $game_message.texts / .choices (VX/Ace) или $game_temp.message_text (XP).
# Патчим Window_Message: перед показом окна переводим тексты на месте —
# окно рисует уже перевод (XP: построчно, выборы — строки после choice_start).
#
# Выборы и пункты меню:
#   * VX Ace: Window_Command#add_command (через него идут все команды и
#     Window_ChoiceList#make_command_list) + Window_ChoiceList#start/#refresh
#     + Window_Message#input_choice + Game_Message#add/add_choice(если есть);
#   * VX: выборы лежат в $game_message.texts после choice_start (переводит
#     Window_Message#start_message), команды — массив @commands в
#     Window_Command (патчим refresh/draw_item);
#   * XP: выборы — строки $game_temp.message_text после choice_start
#     (Window_Message#refresh переводит построчно), команды — @commands в
#     Window_Command + Window_ShopCommand/Window_PartyCommand.
#   * Window_Help#set_text — подсказки/описания (опционально).
# Все обёртки: только строки без кириллицы, числа/знаки/управляющие коды не
# трогаем, rescue — ошибка перевода не роняет игру.
module OpenTranslatorPatch
  # --- безопасный перевод строк для выборов/меню ---
  # Кириллица в строке = уже переведено (или игра русская) — не трогаем.
  CYRILLIC_RE = /[\u0400-\u04FF]/
  # «Содержательная» строка: есть хотя бы одна буква (латиница/CJK/кана/
  # хангыль). Числа, знаки препинания, управляющие коды (\C[1], \N[1]) и
  # пустые строки не переводим — их нельзя ломать.
  LETTER_RE = /[A-Za-z\u00C0-\u024F\u0370-\u03FF\u3040-\u30FF\u3400-\u9FFF\uAC00-\uD7AF]/

  def self.tr(s)
    return s unless s.is_a?(String)
    return s if s.empty?
    return s if s =~ CYRILLIC_RE
    return s if s.length < 2
    # Управляющие коды RGSS (\C[1], \N[2], \G, \., \|, \!, \>, \<, \^, \\) —
    # не текст: строку из одних кодов (или числа/знаки) не переводём.
    plain = s.gsub(/\\[A-Za-z]+(\[\d+\])?/, '').gsub(/\\[^A-Za-z]/, '')
    return s if plain !~ LETTER_RE
    OpenTranslatorBridge::MAPPER_TRANSLATE_ON[0] ? OpenTranslatorBridge.translate(s) : s
  rescue StandardError => e
    OpenTranslatorBridge.log('tr error: ' + e.message)
    s
  end

  # Массив строк (тексты/выборы/команды) — переводим элементы на месте.
  def self.tr_array(arr)
    return arr unless arr.is_a?(Array)
    arr.map! { |v| v.is_a?(String) ? tr(v) : v }
    arr
  rescue StandardError => e
    OpenTranslatorBridge.log('tr_array error: ' + e.message)
    arr
  end

  # RGSS1 (XP): выборы — строки внутри $game_temp.message_text после
  # $game_temp.choice_start. Переводим построчно, сохраняя \n и пустую
  # хвостовую строку — разбиение окна и курсор выбора не сдвигаются.
  def self.tr_xp_message_text(mt)
    return mt unless mt.is_a?(String)
    return mt if mt.empty?
    lines = mt.split("\n", -1)
    changed = false
    lines.each_index do |i|
      s = lines[i]
      next unless s.is_a?(String)
      t = tr(s)
      next if t == s
      lines[i] = t
      changed = true
    end
    changed ? lines.join("\n") : mt
  rescue StandardError => e
    OpenTranslatorBridge.log('tr_xp_message_text error: ' + e.message)
    mt
  end

  # RGSS1/2 (XP/VX): пункты меню лежат массивом в @commands
  # (Window_Command, Window_ShopCommand, Window_PartyCommand).
  def self.tr_commands_var(obj)
    arr = obj.instance_variable_get(:@commands)
    tr_array(arr) if arr.is_a?(Array)
  rescue StandardError => e
    OpenTranslatorBridge.log('tr_commands_var error: ' + e.message)
  end

  def self.tr_command_at(obj, index)
    arr = obj.instance_variable_get(:@commands)
    return unless arr.is_a?(Array) && index.is_a?(Integer)
    return if index < 0 || index >= arr.size
    v = arr[index]
    # 0.90: draw_item — ТОЛЬКО кэш (без сети и без постановки в очередь).
    if v.is_a?(String)
      cv = OpenTranslatorBridge::CACHE[v]
      arr[index] = cv if cv && cv != v
    end
  rescue StandardError => e
    OpenTranslatorBridge.log('tr_command_at error: ' + e.message)
  end

  # 0.90: применить готовые переводы к окну (главный поток, из обёрток
  # update/refresh). Возвращает true, если что-то заменено; refresh окна
  # вызывается ОДИН раз (guard от рекурсии).
  def self.ot_apply_ready(obj, kind)
    return false if obj.nil?
    return false if $ot_apply_guard
    begin
      return false if OpenTranslatorBridge::DONE.empty?
    rescue StandardError
      return false
    end
    $ot_apply_guard = true
    changed = false
    last_tr = nil
    begin
      if obj.instance_variable_get(:@__ot_in_refresh)
        return false
      end
      if kind == :message
        begin
          if defined?($game_message) && $game_message
            if $game_message.respond_to?(:texts) && $game_message.texts.is_a?(Array)
              arr = $game_message.texts
              i = 0
              while i < arr.size
                s = arr[i]
                if s.is_a?(String) && OpenTranslatorBridge::DONE.delete(s)
                  t = OpenTranslatorBridge::CACHE[s]
                  if t && t != s
                    arr[i] = t
                    changed = true
                    last_tr = t
                  end
                end
                i += 1
              end
            end
            if $game_message.respond_to?(:choices) && $game_message.choices.is_a?(Array)
              arr2 = $game_message.choices
              i2 = 0
              while i2 < arr2.size
                s2 = arr2[i2]
                if s2.is_a?(String) && OpenTranslatorBridge::DONE.delete(s2)
                  t2 = OpenTranslatorBridge::CACHE[s2]
                  if t2 && t2 != s2
                    arr2[i2] = t2
                    changed = true
                  end
                end
                i2 += 1
              end
            end
          end
          if defined?($game_temp) && $game_temp &&
             $game_temp.respond_to?(:message_text) && $game_temp.message_text.is_a?(String)
            mt = $game_temp.message_text
            if mt && !mt.empty?
              lines = mt.split("\n", -1)
              lchanged = false
              lines.each_index do |li|
                ls = lines[li]
                if ls.is_a?(String) && OpenTranslatorBridge::DONE.delete(ls)
                  lt = OpenTranslatorBridge::CACHE[ls]
                  if lt && lt != ls
                    lines[li] = lt
                    lchanged = true
                    last_tr = lt
                  end
                end
              end
              if lchanged
                $game_temp.message_text = lines.join("\n")
                changed = true
              end
            end
          end
        rescue StandardError => e1
          OpenTranslatorBridge.log('ot_apply_ready message error: ' + e1.message)
        end
      elsif kind == :command || kind == :choice
        begin
          arr = obj.instance_variable_get(:@commands)
          if arr.is_a?(Array)
            arr.each_index do |ai|
              s = arr[ai]
              next unless s.is_a?(String)
              if OpenTranslatorBridge::DONE.delete(s)
                t = OpenTranslatorBridge::CACHE[s]
                if t && t != s
                  arr[ai] = t
                  changed = true
                end
              end
            end
          end
          list = obj.instance_variable_get(:@list)
          if list.is_a?(Array)
            list.each do |item|
              next unless item.is_a?(Hash)
              s = item[:name]
              next unless s.is_a?(String)
              if OpenTranslatorBridge::DONE.delete(s)
                t = OpenTranslatorBridge::CACHE[s]
                if t && t != s
                  item[:name] = t
                  changed = true
                end
              end
            end
          end
        rescue StandardError => e2
          OpenTranslatorBridge.log('ot_apply_ready list error: ' + e2.message)
        end
      elsif kind == :help
        begin
          ht = obj.instance_variable_get(:@text)
          if ht.is_a?(String) && OpenTranslatorBridge::DONE.delete(ht)
            hd = OpenTranslatorBridge::CACHE[ht]
            if hd && hd != ht
              obj.instance_variable_set(:@text, hd)
              changed = true
            end
          end
        rescue StandardError => e3
          OpenTranslatorBridge.log('ot_apply_ready help error: ' + e3.message)
        end
      end
      if changed
        # Оверлей/буфер последней строки: показываем свежий перевод.
        if last_tr
          begin
            OpenTranslatorBridge::LAST_TEXT[0] = last_tr
            OpenTranslatorBridge.overlay_push(last_tr)
          rescue StandardError
          end
        end
        begin
          obj.instance_variable_set(:@__ot_in_refresh, true)
          if obj.respond_to?(:refresh, true)
            obj.send(:refresh)
          end
        rescue StandardError => e4
          OpenTranslatorBridge.log('ot_apply_ready refresh error: ' + e4.message)
        ensure
          begin
            obj.instance_variable_set(:@__ot_in_refresh, false)
          rescue StandardError
          end
        end
      end
    ensure
      $ot_apply_guard = false
    end
    changed
  end

  # Обернуть метод класса: перед оригиналом выполнить блок (self, args);
  # оригинал вызывается всегда; ошибка перевода/патча игру не роняет.
  # marker на классе — идемпотентность (patch! зовётся из потока-ожидалки).
  def self.wrap_method(klass, mname, tag, marker, &blk)
    return false if klass.respond_to?(marker)
    return false unless klass.method_defined?(mname) || klass.private_method_defined?(mname)
    was_private = klass.private_method_defined?(mname) && !klass.method_defined?(mname)
    orig = "ot_original_#{mname}".to_sym
    klass.class_eval do
      alias_method orig, mname unless method_defined?(orig) || private_method_defined?(orig)
      define_method(mname) do |*args|
        begin
          blk.call(self, args)
        rescue StandardError => e
          OpenTranslatorBridge.log(tag + ' patch error: ' + e.message)
        end
        send(orig, *args)
      end
      private mname if was_private
    end
    klass.define_singleton_method(marker) { true }
    true
  end

  def self.patch_game_message!()
    labels = []
    return labels unless Object.const_defined?(:Game_Message, false)
    gm = Object.const_get(:Game_Message)
    # RGSS3: $game_message.add(text) — реплики.
    ok = wrap_method(gm, :add, 'Game_Message#add', :__ot_patched_gm_add) do |_obj, args|
      args[0] = tr(args[0]) if args[0].is_a?(String)
    end
    labels << 'Game_Message#add' if ok
    # Если игра добавила свой add_choice/addChoice — переводим и его.
    [:add_choice, :addChoice].each do |m|
      next unless gm.method_defined?(m) || gm.private_method_defined?(m)
      ok = wrap_method(gm, m, "Game_Message##{m}", "__ot_patched_gm_#{m}".to_sym) do |_obj, args|
        args[0] = tr(args[0]) if args[0].is_a?(String)
      end
      labels << "Game_Message##{m}" if ok
    end
    labels
  end

  def self.patch_window_message!()
    labels = []
    return labels unless Object.const_defined?(:Window_Message, false)
    wm = Object.const_get(:Window_Message)
    # RGSS3 (VX Ace) — #start (если есть), RGSS2 (VX) — #start_message,
    # RGSS1 (XP) — #refresh (в XP другого шва нет). В дефолтном VX Ace
    # Window_Message#start отсутствует — там текст идёт через Game_Message#add,
    # выборы через Window_ChoiceList/Window_Command.
    mname = if wm.method_defined?(:start) || wm.private_method_defined?(:start)
              :start
            elsif wm.method_defined?(:start_message) || wm.private_method_defined?(:start_message)
              :start_message
            elsif wm.method_defined?(:refresh) || wm.private_method_defined?(:refresh)
              :refresh
            end
    if mname
      ok = wrap_method(wm, mname, "Window_Message##{mname}", "__ot_patched_wm_#{mname}".to_sym) do |_obj, _args|
        begin
          if defined?($game_message) && $game_message
            if $game_message.respond_to?(:texts) && $game_message.texts.is_a?(Array)
              tr_array($game_message.texts)
            end
            if $game_message.respond_to?(:choices) && $game_message.choices.is_a?(Array)
              tr_array($game_message.choices)
            end
          end
          if defined?($game_temp) && $game_temp &&
             $game_temp.respond_to?(:message_text) &&
             $game_temp.message_text.is_a?(String)
            mt = $game_temp.message_text
            if mt && !mt.empty?
              nt = tr_xp_message_text(mt)
              $game_temp.message_text = nt if nt != mt
            end
          end
        rescue StandardError => e
          OpenTranslatorBridge.log('wm patch error: ' + e.message)
        end
      end
      labels << "Window_Message##{mname}" if ok
    end
    # RGSS3: дополнительные выборы переводятся в Window_ChoiceList, а
    # input_choice — страховка для кастомных окон выбора без add_command.
    ok = wrap_method(wm, :input_choice, 'Window_Message#input_choice', :__ot_patched_wm_input_choice) do |_obj, _args|
      begin
        if defined?($game_message) && $game_message &&
           $game_message.respond_to?(:choices) && $game_message.choices.is_a?(Array)
          tr_array($game_message.choices)
        end
      rescue StandardError => e
        OpenTranslatorBridge.log('wm input_choice error: ' + e.message)
      end
    end
    labels << 'Window_Message#input_choice' if ok
    # 0.90: главный поток применяет готовый перевод в update (refresh — один
    # раз, если текст окна/выбора заменён).
    ok = wrap_method(wm, :update, 'Window_Message#update', :__ot_patched_wm_update) do |obj, _args|
      ot_apply_ready(obj, :message)
    end
    labels << 'Window_Message#update' if ok
    ok = wrap_method(wm, :refresh, 'Window_Message#refresh', :__ot_patched_wm_refresh) do |obj, _args|
      ot_apply_ready(obj, :message)
    end
    labels << 'Window_Message#refresh' if ok
    labels
  end

  def self.patch_choice_list!()
    labels = []
    return labels unless Object.const_defined?(:Window_ChoiceList, false)
    wcl = Object.const_get(:Window_ChoiceList)
    # Window_ChoiceList#start (и refresh): переводим $game_message.choices
    # до make_command_list/вывода — работает и без Window_Command#add_command.
    [:start, :refresh].each do |m|
      next unless wcl.method_defined?(m) || wcl.private_method_defined?(m)
      ok = wrap_method(wcl, m, "Window_ChoiceList##{m}", "__ot_patched_wcl_#{m}".to_sym) do |_obj, _args|
        begin
          if defined?($game_message) && $game_message &&
             $game_message.respond_to?(:choices) && $game_message.choices.is_a?(Array)
            tr_array($game_message.choices)
          end
        rescue StandardError => e
          OpenTranslatorBridge.log('wcl patch error: ' + e.message)
        end
      end
      labels << "Window_ChoiceList##{m}" if ok
    end
    ok = wrap_method(wcl, :update, 'Window_ChoiceList#update', :__ot_patched_wcl_update) do |obj, _args|
      ot_apply_ready(obj, :choice)
    end
    labels << 'Window_ChoiceList#update' if ok
    labels
  end

  def self.patch_command_windows!()
    labels = []
    return labels unless Object.const_defined?(:Window_Command, false)
    wc = Object.const_get(:Window_Command)
    # RGSS3 (VX Ace): Window_Command#add_command(name, symbol, enabled, ext).
    # Через него идут ВСЕ команды (меню, магазин, бой, титул) и выборы
    # (Window_ChoiceList#make_command_list вызывает add_command(choice, :choice)).
    if wc.method_defined?(:add_command) || wc.private_method_defined?(:add_command)
      ok = wrap_method(wc, :add_command, 'Window_Command#add_command', :__ot_patched_wc_add_command) do |_obj, args|
        args[0] = tr(args[0]) if args[0].is_a?(String)
      end
      labels << 'Window_Command#add_command' if ok
    end
    # RGSS1/2 (XP/VX): команды — массив @commands, переданный в
    # Window_Command#initialize(width, commands, ...). translate
    # refresh (initialize/setup) и draw_item (окна без refresh).
    ok = wrap_method(wc, :refresh, 'Window_Command#refresh', :__ot_patched_wc_refresh) do |obj, _args|
      tr_commands_var(obj)
    end
    labels << 'Window_Command#refresh' if ok
    ok = wrap_method(wc, :draw_item, 'Window_Command#draw_item', :__ot_patched_wc_draw_item) do |obj, args|
      tr_command_at(obj, args[0])
    end
    labels << 'Window_Command#draw_item' if ok
    ok = wrap_method(wc, :update, 'Window_Command#update', :__ot_patched_wc_update) do |obj, _args|
      ot_apply_ready(obj, :command)
    end
    labels << 'Window_Command#update' if ok

    # XP: Window_ShopCommand / Window_PartyCommand < Window_Selectable (не
    # Window_Command) и задают @commands напрямую в initialize.
    [:Window_ShopCommand, :Window_PartyCommand].each do |cname|
      next unless Object.const_defined?(cname, false)
      kl = Object.const_get(cname)
      next if kl.ancestors.include?(wc)
      ok = wrap_method(kl, :draw_item, "#{cname}#draw_item", "__ot_patched_#{cname}_draw_item".to_sym) do |obj, args|
        tr_command_at(obj, args[0])
      end
      labels << "#{cname}#draw_item" if ok
      ok = wrap_method(kl, :refresh, "#{cname}#refresh", "__ot_patched_#{cname}_refresh".to_sym) do |obj, _args|
        tr_commands_var(obj)
      end
      labels << "#{cname}#refresh" if ok
    end
    labels
  end

  def self.patch_help!()
    labels = []
    return labels unless Object.const_defined?(:Window_Help, false)
    wh = Object.const_get(:Window_Help)
    # Подсказки/описания предметов и навыков (XP/VX/VX Ace).
    ok = wrap_method(wh, :set_text, 'Window_Help#set_text', :__ot_patched_help_set_text) do |_obj, args|
      args[0] = tr(args[0]) if !args.empty? && args[0].is_a?(String)
    end
    labels << 'Window_Help#set_text' if ok
    ok = wrap_method(wh, :update, 'Window_Help#update', :__ot_patched_help_update) do |obj, _args|
      ot_apply_ready(obj, :help)
    end
    labels << 'Window_Help#update' if ok
    labels
  end

  def self.patch_generic_text!()
    labels = []
    # 0.92: любые окна, рисующие текст через Window_Base#draw_text/_ex
    # (журнал квестов, навыки, статус, меню сохранения/загрузки, настройки,
    # магазины и пр.). Берём перевод из кэша; промах — в фоновую очередь.
    # При приходе перевода (GENERIC_DIRTY) update окна вызывает refresh —
    # первый же кадр после ответа моста показывает перевод.
    if Object.const_defined?(:Window_Base, false)
      wb = Object.const_get(:Window_Base)
      [:draw_text, :draw_text_ex].each do |m|
        next unless wb.method_defined?(m) || wb.private_method_defined?(m)
        ok = wrap_method(wb, m, "Window_Base##{m}", "__ot_patched_wb_#{m}".to_sym) do |_obj, args|
          begin
            args.each_index do |i|
              v = args[i]
              if v.is_a?(String) && !v.empty?
                tv = tr(v)
                args[i] = tv if tv && tv != v
              end
            end
          rescue StandardError => e
            OpenTranslatorBridge.log('generic ' + m.to_s + ' error: ' + e.message)
          end
        end
        labels << "Window_Base##{m}" if ok
      end
      if wb.method_defined?(:update) || wb.private_method_defined?(:update)
        ok = wrap_method(wb, :update, 'Window_Base#update', :__ot_patched_wb_update) do |obj, _args|
          begin
            # 0.93 (RT-02): обновляем окно один раз на новое поколение переводов
            # и не чаще 0.25 с; при отсутствии новых переводов refresh не идёт.
            gen = GENERIC_GEN[0]
            if (@ot_generic_gen || -1) != gen
              now = Time.now.to_f
              if now - (@ot_generic_refresh_at || 0) > 0.25
                @ot_generic_refresh_at = now
                @ot_generic_gen = gen
                begin
                  obj.send(:refresh) if obj.respond_to?(:refresh, true)
                rescue StandardError
                end
              end
            end
          rescue StandardError
          end
        end
        labels << 'Window_Base#update' if ok
      end
    end
    labels
  end

  # Идемпотентно установить все доступные патчи; вернуть список новых.
  def self.patched_labels()
    @patched_labels ||= []
  end

  def self.apply!()
    labels = []
    [:patch_game_message!, :patch_window_message!, :patch_choice_list!,
     :patch_command_windows!, :patch_help!, :patch_generic_text!].each do |m|
      begin
        labels.concat(send(m))
      rescue StandardError => e
        OpenTranslatorBridge.log(m.to_s + ' error: ' + e.class.to_s + ' ' + e.message)
      end
    end
    patched_labels.concat(labels)
    labels
  end

  def self.finish(label)
    OpenTranslatorBridge.log('patched ' + label)
    # Сначала hello (быстро, независимо), потом пробный перевод — если probe
    # подвиснет, сервер всё равно уже знает, что хук жив.
    # Обычно hello уже отправлен при загрузке хука (см. выше); повторяем
    # только если та попытка не удалась (мост ещё не поднялся и т.п.).
    OpenTranslatorBridge.hello() unless OpenTranslatorBridge.hello_sent?
    OpenTranslatorBridge.start_ready_watch(label)
    begin
      probe = OpenTranslatorBridge.translate('こんにちは')
      OpenTranslatorBridge.log('probe=' + probe.to_s)
    rescue StandardError => e
      OpenTranslatorBridge.log('probe error: ' + e.message)
    end
    true
  end

  def self.patch!()
    labels = apply!()
    if labels.empty? && patched_labels.empty?
      ($ot_patch_dbg ||= 0)
      $ot_patch_dbg += 1
      if $ot_patch_dbg <= 6
        msg = 'patch!: GM=' + Object.const_defined?(:Game_Message, false).to_s +
              ' WM=' + Object.const_defined?(:Window_Message, false).to_s +
              ' WC=' + Object.const_defined?(:Window_Command, false).to_s +
              ' WCL=' + Object.const_defined?(:Window_ChoiceList, false).to_s
        if Object.const_defined?(:Window_Message, false)
          msg += ' wm=' + Object.const_get(:Window_Message).instance_methods(false).map(&:to_s).grep(/start|message|text|add|choice|refresh/i).join(',')
        end
        if Object.const_defined?(:Game_Message, false)
          msg += ' gm=' + Object.const_get(:Game_Message).instance_methods(false).map(&:to_s).grep(/add|text|start|choice/i).join(',')
        end
        OpenTranslatorBridge.log(msg)
      end
      return false
    end
    finish(patched_labels.join('+'))
  rescue StandardError => e
    OpenTranslatorBridge.log('patch error: ' + e.class.to_s + ' ' + e.message)
    false
  end
end

begin
  OpenTranslatorKeys.install!()
rescue StandardError
end
unless OpenTranslatorPatch.patch!()
  Thread.new do
    4000.times do
      begin
        OpenTranslatorKeys.install!()
      rescue StandardError
      end
      break if OpenTranslatorPatch.patch!()
      sleep 0.05
    end
  end
end

# Поздний патчер: подхватывает классы, появившиеся после первого patch!
# (порядок загрузки скриптов у игр разный). apply! идемпотентен.
Thread.new do
  sleep 0.5
  100.times do
    begin
      late = OpenTranslatorPatch.apply!()
      if late && !late.empty?
        late.each { |l| OpenTranslatorBridge.log('patched (late) ' + l) }
      end
    rescue StandardError
    end
    sleep 0.2
  end
end

# ============================================================
#  — читы. Сервер пишет data/cheats/<sha1(exe)>.json
# (POST /api/cheats/apply), а launch.js кладёт путь к нему в env
# OT_CHEAT_FILE процесса mkxp-z. Поток перепроверяет файл раз
# в 2 секунды: содержимое изменилось ИЛИ появился новый инстанс
# $game_variables (новая игра/загрузка сейва) — исполняет ruby-
# команды через eval ($game_variables[1] = 999999,
# $game_party.gain_gold(999999)). Пока игровые объекты не готовы
# ($game_variables nil) — ждём следующего тика.
# ============================================================
module OpenTranslatorCheats
  CHEAT_FILE = ENV['OT_CHEAT_FILE'] || ''
  @last_raw = nil
  @gv_seen = nil

  # Текущий $game_variables или nil (до создания игровых объектов).
  def self.gv
    $game_variables
  rescue StandardError
    nil
  end

  # True, если $game_variables сменился (новая игра/сейв) или ещё не видали.
  def self.fresh_session?
    g = gv
    return false unless g
    if @gv_seen.nil? || !@gv_seen.equal?(g)
      @gv_seen = g
      return true
    end
    false
  end

  def self.apply!
    return false if CHEAT_FILE.empty?
    raw = nil
    begin
      raw = File.read(CHEAT_FILE)
    rescue StandardError
      raw = nil                       # файла нет/битый — ждём
    end
    changed = !raw.nil? && raw != @last_raw
    return false unless changed || fresh_session?
    return false unless gv            # игра ещё не создала объекты
    doc = begin
      JSON.parse(raw)
    rescue StandardError
      nil
    end
    cmds = doc.is_a?(Hash) ? doc['commands'] : nil
    return false unless cmds.is_a?(Array) && !cmds.empty?
    ok = 0
    cmds.each do |cmd|
      begin
        eval(cmd)
        ok += 1
      rescue StandardError => e
        OpenTranslatorBridge.log('cheat cmd error: ' + cmd.to_s + ' -> ' + e.message)
      end
    end
    @last_raw = raw
    OpenTranslatorBridge.log('cheat: applied ' + ok.to_s + '/' + cmds.size.to_s +
      ' commands (preset: ' + (doc['preset'] || '').to_s + ')')
    true
  end

  def self.start
    return if CHEAT_FILE.empty?
    OpenTranslatorBridge.log('cheat: watching ' + CHEAT_FILE)
    Thread.new do
      loop do
        begin
          apply!
        rescue StandardError
        end
        sleep 2
      end
    end
  end
end

OpenTranslatorCheats.start

# --- eval-мост (ot_eval_thread): начало ---
#  — eval-очередь живой игры (server/evalmv.js + server/cheatrgss.js).
# Тот же транспорт, что у MV-хука (hooks/mv/ot_hook.js), но на Ruby:
# каждые ~1.5 с GET <BRIDGE>/api/game/commands?gameExe=<GAME_EXE>, для
# каждой команды {id, code} исполняем Ruby-код через eval(code,
# TOPLEVEL_BINDING) (оттуда видны $game_switches/$game_variables/...),
# результат шлём POST <BRIDGE>/api/game/commands/result
# {id, gameExe, ok:true, result} или {id, gameExe, ok:false, error}.
# Фоновая нить: ошибки исполнения и недоступный мост глотаем (rescue
# Exception — SyntaxError тоже), короткие таймауты 2 с, поток не умирает
# и не тормозит игру. Запуск — рядом с наблюдением CHEAT_FILE.
module OpenTranslatorBridge
  # Универсальный JSON-запрос к мосту (в стиле translate/hello/mapper_load;
  # общий BRIDGE, Net::HTTP, короткие таймауты). Возвращает [код_HTTP,
  # JSON|nil]; мост недоступен -> [0, nil] без записи в лог (не спамим
  # ot_hook_boot.txt на каждый тик).
  def self.bridge_request(method, path, body)
    begin
      uri = URI.parse(BRIDGE + path)
      http = Net::HTTP.new(uri.host, uri.port)
      http.open_timeout = 2
      http.read_timeout = 2
      if method.to_s.upcase == 'POST'
        req = Net::HTTP::Post.new(uri.request_uri, hook_headers({ 'Content-Type' => 'application/json' }))
        req.body = body.nil? ? '{}' : JSON.generate(body)
      else
        req = Net::HTTP::Get.new(uri.request_uri, hook_headers({}))
      end
      res = http.request(req)
      out = nil
      begin
        out = JSON.parse(res.body.to_s) unless res.body.to_s.empty?
      rescue StandardError
        out = nil
      end
      [res.code.to_i, out]
    rescue StandardError
      [0, nil]
    end
  end
end

module OpenTranslatorEval
  @started = false

  # JSON-безопасное значение результата eval: пробуем сериализовать
  # (JSON.generate -> JSON.parse), иначе отдаём String(result).
  def self.json_safe(v)
    begin
      return JSON.parse(JSON.generate(v))
    rescue StandardError
    end
    begin
      return v.to_s
    rescue StandardError
      return ''
    end
  end

  # Исполнить Ruby-код команды в TOPLEVEL_BINDING игры.
  # Возвращает [ok, result|error_string]. rescue Exception: SyntaxError
  # (ScriptError) и NameError — не StandardError, без этого поток умирал.
  def self.run_code(code)
    begin
      bnd = defined?(TOPLEVEL_BINDING) ? TOPLEVEL_BINDING : binding
      res = eval(code.to_s, bnd)
      [true, json_safe(res)]
    rescue Exception => e
      bt = ''
      begin
        bt = (e.backtrace || [])[0, 4].join(' | ')
      rescue StandardError
        bt = ''
      end
      [false, e.class.to_s + ': ' + e.message.to_s + (bt.empty? ? '' : ' @ ' + bt)]
    end
  end

  # Один опрос очереди: GET -> исполнить -> POST результата.
  def self.poll_once
    q = '?gameExe=' + URI.encode_www_form_component(OpenTranslatorBridge::GAME_EXE.to_s)
    code, doc = OpenTranslatorBridge.bridge_request('GET', '/api/game/commands' + q, nil)
    return false unless code == 200 && doc.is_a?(Hash)
    cmds = doc['commands']
    return true unless cmds.is_a?(Array) && !cmds.empty?
    cmds.each do |c|
      next unless c.is_a?(Hash) && c['id']
      ok, val = run_code(c['code'])
      payload = { 'id' => c['id'].to_s, 'gameExe' => OpenTranslatorBridge::GAME_EXE }
      if ok
        payload['ok'] = true
        payload['result'] = val
      else
        payload['ok'] = false
        payload['error'] = val.to_s
      end
      OpenTranslatorBridge.bridge_request('POST', '/api/game/commands/result', payload)
    end
    true
  end

  # Запуск фоновой нити (один раз). Ошибка нити не роняет игру.
  def self.start
    return false if @started
    @started = true
    OpenTranslatorBridge.log('eval: очередь команд запущена (game/commands)')
    Thread.new do
      loop do
        begin
          poll_once
        rescue Exception => e
          begin
            OpenTranslatorBridge.log('eval thread error: ' + e.class.to_s + ': ' + e.message.to_s)
          rescue StandardError
          end
        end
        sleep 1.5
      end
    end
    true
  end
end

begin
  OpenTranslatorEval.start
rescue StandardError
end
# --- eval-мост (ot_eval_thread): конец ---

#  — живая смена масштаба шрифта: патч Bitmap + фоновый опрос
begin
  OpenTranslatorLiveFont.install!()
  OpenTranslatorLiveFont.start()
rescue StandardError
end

# ==== Автозапуск моста: прямой запуск игры (ярлык/exe, без программы) ====
module OpenTranslatorBridge
  def self.ping_bridge
    begin
      uri = URI.parse(BRIDGE + '/api/hook/ping')
      http = Net::HTTP.new(uri.host, uri.port)
      http.open_timeout = 1
      http.read_timeout = 1
      res = http.get(uri.request_uri, hook_headers({}))
      return res && res.code.to_s == '200'
    rescue StandardError
      return false
    end
  end

  # Мост не отвечает — поднимаем сервер OpenTranslator (node server/index.js
  # --port=… --no-browser) по _OtScripts/ot_hook_config.json (otDir, nodeExe)
  # и ждём до 6 с (0.87: было 20 с). Через программу (OT_BRIDGE задан) не вызывается.
  def self.ensure_bridge
    return true if OpenTranslatorBridge.ping_bridge
    cfg = nil
    begin
      cp = File.join(File.dirname(__FILE__), 'ot_hook_config.json')
      cfg = JSON.parse(File.read(cp)) if File.file?(cp)
    rescue StandardError
      cfg = nil
    end
    return false unless cfg && cfg['otDir']
    node = cfg['nodeExe'] || 'node'
    idx = File.join(cfg['otDir'], 'server', 'index.js')
    return false unless File.file?(idx)
    port = BRIDGE[/:(\d+)/, 1] || '37883'
    begin
      Process.spawn(node, idx, "--port=#{port}", '--no-browser',
                    chdir: cfg['otDir'], out: File::NULL, err: File::NULL)
    rescue StandardError
      return false
    end
    12.times do
      sleep 0.5
      return true if OpenTranslatorBridge.ping_bridge
    end
    false
  end
end

begin
  OpenTranslatorBridge.ensure_bridge if ENV['OT_BRIDGE'].to_s.empty?
rescue StandardError
end
