-- ============================================================
-- OpenTranslator — OtHook: UE5 live-перевод UMG-виджетов.
--
-- UE4SS Lua не имеет сокетов => двусторонний канал через две
-- append-only файл-очки (паттерн DRGTranslate / ue4ss-bridge):
--   <dir>/to_bridge.txt   игра -> сервер  (строки "TR\t<текст>")
--   <dir>/to_game.txt     сервер -> игра  (строки "RES\t<перевод>")
-- Каталог — из env OT_UE4SS_DIR (ставит server/launch.js),
-- фолбэк %APPDATA%\OpenTranslatorUE4SS.
--
-- Перевод: периодический проход по TextBlock'ам (FindAllOf),
-- чтение Text -> если перевода нет в кэше, запрос к серверу;
-- когда ответ пришёл — SetText(FText(...)) на游戏 thread.
-- Кэш персистент в <dir>/cache.txt ("текст\tперевод" на строку),
-- поэтому повторный запуск игры мгновенно даёт RU.
-- ============================================================

local DIR = os.getenv("OT_UE4SS_DIR")
if not DIR or DIR == "" then
  DIR = (os.getenv("APPDATA") or os.getenv("TEMP") or ".") .. "/OpenTranslatorUE4SS"
end
local PATH_REQUEST = DIR .. "/to_bridge.txt"
local PATH_RESPONSE = DIR .. "/to_game.txt"
local PATH_CACHE = DIR .. "/cache.txt"
local PATH_BEAT = DIR .. "/ot_hook_beat.txt"

local cache = {}        -- текст -> перевод
local requested = {}    -- текст -> true (запрос уже отправлен)
local replaced = {}     -- перевод -> true (уже подставлен нами)
local readOffset = 0
local tick = 0
local started = false

-- ---------- утилиты ----------

local function log(...)
  local ok, s = pcall(string.format, ...)
  print("[OtHook] " .. (ok and s or tostring((...))) .. "\n")
end

-- FString/FText/RemoteUnrealParam/string -> Lua string (как DRG util.tostr)
local function tostr(v)
  if v == nil then return "" end
  local t = type(v)
  if t == "string" then return v end
  if t == "number" or t == "boolean" then return tostring(v) end
  local ok, inner = pcall(function() return v:get() end)
  if ok and inner ~= nil and inner ~= v then return tostr(inner) end
  local ok2, s = pcall(function() return v:ToString() end)
  if ok2 and type(s) == "string" then return s end
  return tostring(v)
end

local function esc(s)
  s = tostring(s or "")
  s = s:gsub("\\", "\\\\"):gsub("\t", "\\t"):gsub("\r", "\\r"):gsub("\n", "\\n")
  return s
end

local function unesc(s)
  local out = (tostring(s or ""):gsub("\\(.)", function(c)
    if c == "t" then return "\t" end
    if c == "n" then return "\n" end
    if c == "r" then return "\r" end
    if c == "\\" then return "\\" end
    return "\\" .. c
  end))
  return out
end

-- ---------- кэш ----------

local function loadCache()
  local f = io.open(PATH_CACHE, "rb")
  if not f then return end
  for line in f:lines() do
    local a, b = line:match("^([^\t]*)\t(.*)$")
    if a and b ~= nil and b ~= "" then cache[unesc(a)] = unesc(b) end
  end
  f:close()
end

local function saveCache()
  local f = io.open(PATH_CACHE, "wb")
  if not f then return end
  for k, v in pairs(cache) do
    f:write(esc(k) .. "\t" .. esc(v) .. "\n")
  end
  f:close()
end

-- ---------- канал ----------

local function sendRequest(text)
  local f = io.open(PATH_REQUEST, "ab")
  if not f then return false end
  f:write("TR\t" .. esc(text) .. "\n")
  f:close()
  return true
end

-- читает to_game.txt с сохранённого offset; формат строки "RES\t<orig>\t<перевод>"
local function pollResponse()
  local f = io.open(PATH_RESPONSE, "rb")
  if not f then return 0 end
  local len = f:seek("end") -- длина файла (без аргумента seek() вернул бы 0)
  if len < readOffset then readOffset = 0 end -- файл пересоздан
  f:seek("set", readOffset)
  local n = 0
  for line in f:lines() do
    local orig, tr = line:match("^RES\t([^\t]*)\t(.*)$")
    if orig and tr and tr ~= "" then
      cache[unesc(orig)] = unesc(tr)
      n = n + 1
    end
  end
  readOffset = f:seek()
  f:close()
  if n > 0 then saveCache() end
  return n
end

-- ---------- обход виджетов ----------

local function setBlockText(tb, text)
  -- 1) UFUNCTION SetText(FText)  2) запись свойства Text
  local ok1 = pcall(function() tb:SetText(FText(text)) end)
  if ok1 then return true end
  local ok2 = pcall(function() tb.Text = FText(text) end)
  return ok2
end

local function translatePass()
  local okRun, errRun = pcall(function()
    local blocks = FindAllOf("TextBlock")
    if not blocks then return end
    local changed = 0
    for _, tb in ipairs(blocks) do
      local okv, valid = pcall(function() return tb:IsValid() end)
      if okv and valid then
        local ok, cur = pcall(function() return tostr(tb.Text) end)
        if ok and cur and cur ~= "" and not replaced[cur] then
          local tr = cache[cur]
          if tr and tr ~= cur then
            if setBlockText(tb, tr) then
              replaced[tr] = true
              changed = changed + 1
            end
          elseif not requested[cur] then
            requested[cur] = true
            sendRequest(cur)
          end
        end
      end
    end
    if changed > 0 then
      log("виджетов переведено за проход: " .. changed)
    end
  end)
  if not okRun then
    -- pcall возвращает текст ошибки вторым значением (раньше логировался "false")
    log("ошибка прохода: " .. tostring(errRun))
  end
end

-- ---------- цикл ----------

local function inGameThread(fn)
  if type(ExecuteInGameThread) == "function" then
    ExecuteInGameThread(function()
      local ok, err = pcall(fn)
      if not ok then log("game-thread error: " .. tostring(err)) end
    end)
  else
    local ok, err = pcall(fn)
    if not ok then log("error: " .. tostring(err)) end
  end
end

local function loopBody()
  tick = tick + 1
  pollResponse()
  inGameThread(translatePass)
  -- beat-маркер жизни (для терминала/скриншот-прогона)
  if tick % 10 == 1 then
    local f = io.open(PATH_BEAT, "wb")
    if f then f:write(os.time() .. "\n"); f:close() end
  end
end

local function startLoop()
  if type(LoopAsync) == "function" then
    LoopAsync(600, function()
      local ok, err = pcall(loopBody)
      if not ok then log("loop error: " .. tostring(err)) end
      return false
    end)
    log("цикл запущен через LoopAsync(600ms)")
    return true
  end
  if type(ExecuteInGameThreadWithDelay) == "function" then
    local function step()
      local ok, err = pcall(loopBody)
      if not ok then log("loop error: " .. tostring(err)) end
      ExecuteInGameThreadWithDelay(600, step)
    end
    ExecuteInGameThreadWithDelay(600, step)
    log("цикл запущен через ExecuteInGameThreadWithDelay(600ms)")
    return true
  end
  log("!! нет LoopAsync/ExecuteInGameThreadWithDelay — разовый проход")
  inGameThread(translatePass)
  return false
end

-- ---------- init ----------

local function init()
  if started then return end
  started = true
  log("OtHook запущен (UE5 live-перевод виджетов)")
  loadCache()
  log("кэш переводов: " .. (function() local n = 0 for _ in pairs(cache) do n = n + 1 end return n end)() .. " строк")
  -- hello-маркер серверу (доказательство жизни мода)
  local f = io.open(PATH_REQUEST, "ab")
  if f then f:write("HELLO\n"); f:close() end
  startLoop()
end

init()
