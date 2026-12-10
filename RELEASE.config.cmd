@echo off
rem Projektbezogene Einstellungen fuer RELEASE.cmd
set "REPO=geheimniswelten/firefox-codex-mcp"
set "REMOTE=origin"
set "TITLE_TEMPLATE=Firefox MCP-Server {VERSION}"
set "NOTES_DEFAULT=Fehlerkorrekturen und Verbesserungen."
rem Optional: komplette Release-Beschreibung aus einer UTF-8-Text-/Markdown-Datei.
rem Leer lassen, um die bisherige Texteingabe mit NOTES_DEFAULT zu verwenden.
set "NOTES_TEMPLATE_FILE=%~dp0RELEASE-notes.md"
set "ASSET_MASK=dist\firefox-codex-mcp-extension-{VERSION}.xpi"
set "VERSION_FILE=package.json"
set "VERSION_FORMAT=json"
set "VERSION_TRIM_BUILD=0"
set "TAG_PREFIX=v"
