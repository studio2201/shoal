# Makefile — assemble, pack, verify and install the extension.
UUID    := shoal@studio2201.github.io
NAME    := shoal
DIST    := dist
EXTDIR  := $(HOME)/.local/share/gnome-shell/extensions/$(UUID)
SCHEMA  := schemas/org.gnome.shell.extensions.$(NAME).gschema.xml

.PHONY: all build pack test verify install clean
all: build
build:
	@mkdir -p $(DIST)/schemas $(DIST)/ui
	@cp -r core $(DIST)/core
	@cp -r shell/. $(DIST)/shell/
	@rm -f $(DIST)/shell/extension.js $(DIST)/shell/prefs.js
	@rm -rf $(DIST)/shell/brand $(DIST)/shell/schemas $(DIST)/shell/icons
	@rm -f $(DIST)/shell/ui/*.css
	@cp shell/schemas/*.gschema.xml $(DIST)/schemas/
	@cp shell/ui/*.css $(DIST)/ui/
	@if [ -d shell/icons ]; then mkdir -p $(DIST)/icons; cp shell/icons/*.svg $(DIST)/icons/; fi
	@cp metadata.json $(DIST)/metadata.json
	@cp shell/extension.js $(DIST)/extension.js
	@cp shell/prefs.js $(DIST)/prefs.js
pack: build
	@cd $(DIST) && gnome-extensions pack . --force --out-dir=$(CURDIR)/$(DIST) --extra-source=core --extra-source=shell --extra-source=ui $(if $(wildcard $(DIST)/icons),--extra-source=icons) --schema=$(SCHEMA)
test:
	@gjs -m tests/test_functional.js
	@gjs -m tests/test_refusal.js
verify: test
	@harbor verify $(NAME)
install: pack
	@mkdir -p $(EXTDIR) && rm -rf $(EXTDIR)/* && cp -r $(DIST)/. $(EXTDIR)/
	@glib-compile-schemas $(EXTDIR)/schemas
clean:
	@rm -rf $(DIST)
