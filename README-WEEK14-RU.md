AYLA VAULT · WEEK 14 · РЕАЛЬНЫЙ REACT WEB MVP
============================================

ЧТО В АРХИВЕ
- app/ — обновленный сайт на React 19 + Vite 6, с прежним дизайном и улучшенным Devnet-интерфейсом.
- target/idl/simple_vault.json — актуальный Stage C IDL для контроля адресов и инструкций.
- README-WEEK14-RU.md — этот файл.

ЧТО УЖЕ ПОДКЛЮЧЕНО
- IDL + Program ID 2BwR6nNXmBkfuzEc87uuoh62Rv1dNi58Nw4inVjbX4Wc
- Основной токен TVA, второй токен TVB и Raydium-пул из Weeks 11–13.
- Реальное чтение VaultState (in_market, total_tokens, SHARE) и PositionGuard (active/NFT).
- Просмотр балансов без кошелька. Подключение Phantom/Solflare для подписанных операций.
- UserCard PDA, депозит TVA, сжигание SHARE и пропорциональный вывод TVA.
- Read-only стратегия Raydium с подтвержденными Devnet транзакциями.
- Обновленная страница «Материалы защиты» с публичными proof-ссылками.

УСТАНОВКА НА ТВОЕМ WINDOWS + WSL
1. Скачай ZIP в папку Загрузки.
2. В терминале WSL:

   cd ~/projects/ayla-vault
   cp -a app "app_backup_$(date +%Y%m%d_%H%M%S)"
   unzip -o "/mnt/c/Users/leeli/Downloads/Ayla_Week14_Web_MVP.zip" -d ~/projects/ayla-vault
   cd app
   npm ci
   npm run test:week14
   npm run build
   npm run dev

3. Открой Local-ссылку Vite, обычно http://localhost:5173/
4. На главной сразу откроется Devnet. Для чтения состояния кошелек не нужен.
5. Для операции нажми «Кошелёк» и подтверди подключение в Phantom (кошелек должен использовать Devnet).
6. Создай UserCard при ее отсутствии. Чтобы сделать депозит, тестовый кошелёк должен иметь TVA.
7. В разделе Swap & Positions видно реальные состояние Vault и ссылки на публичные транзакции.

ВАЖНО
- Не загружай в проект/чат секретные ключи, seed-фразы, keypair.json или .env с ключами.
- Не запускай повторно скрипты Week 11–13 для создания пула или новой позиции: они уже выполнились.
- Не деплой контракт заново для этой версии фронтенда; сайт использует уже работающий Devnet Program ID.
- Админские Swap/Open/Collect/Close в интерфейсе не отправляются (сознательная мера безопасности), но реальные транзакции уже были выполнены из WSL.
- Devnet токены учебные. При неполадках RPC попробуй «Обновить» или HTTPS RPC Devnet в настройках.
- В среде подготовки ZIP отсутствует доступ к полному npm registry. Здесь проверены JS/JSX синтаксис и конфигурационные тесты, но фактическую сборку и подписание Phantom нужно подтвердить в твоем WSL.
