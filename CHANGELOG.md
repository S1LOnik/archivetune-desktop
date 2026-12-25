# Changelog

## v16.8.0

- Added rounded SDR glass panels and live Caelestia colors in Wallpaper mode, including account controls and the source switcher.
- Limited concurrent library scans, downloads and lyrics requests. Repeated lookups share pending work.
- Protected playback and media controls from delayed responses across source changes. YouTube recovery preserves the resolved video ID.
- Added Apple Music catalog search and previews, plus account-based Yandex Music, VK Music and Zvuk search and playback.
- Preserved source preferences across upgrades and backup imports. JSON and M3U8 playlists now retain provider IDs for these services.

## v16.6.14

- Упрощён экран настроек без удаления функций и без сброса сохранённых параметров пользователя.
- В верхней части настроек добавлены 3 быстрых профиля («Минимал», «Баланс», «Максимум фич») и бейдж «Свой» при индивидуальных изменениях.
- На основном экране оставлены только ежедневные разделы (оформление с переходом к настройке главной, звук и источники, ArchiveTune Connect и обновления).
- Все тонкие технические параметры (DSP, 10-полосный эквалайзер, кэш, тексты, SponsorBlock, системная интеграция, Waybar и бэкапы) перенесены в сворачиваемый раздел «Расширенные» со счётчиком групп.
- Добавлен мгновенный глобальный поиск по настройкам с поддержкой русских и английских синонимов и автоматическим раскрытием совпадений в «Расширенных».

## v16.6.13

- Упоминание мобильного ArchiveTune в настройках теперь ведёт на репозиторий ArchiveTune-Extended и открывается в браузере.
- Тест обновления AppImage проверяет сохранение исходных прав файла при разных значениях `umask`.
- Для публикации подготовлены AppImage и `tar.gz` для Linux x64. После загрузки этих файлов в релиз GitHub они станут доступны для обновления в один клик.

## v16.6.12

- На главной можно скрывать, показывать и менять порядок всех 11 секций, а также выбирать плотность отображения. Настройки доступны в панели «Настроить главную» и в разделе «Интерфейс».
- Исправлено появление дублирующихся значков приложения в системном трее.

## v16.6.11

- Добавлен раздел «О приложении и обновления» с текущей версией, проверкой релизов GitHub и описанием доступного обновления.
- Добавлено обновление из приложения для AppImage, `tar.gz` и чистых Git-копий. Для пакетных установок нужен соответствующий файл в релизе GitHub.
- В настройки добавлены ссылки на репозиторий ArchiveTune Desktop, релизы и сообщения об ошибках.
