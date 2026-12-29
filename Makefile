# Short names for the everyday commands (Issue #133). README.md, "Make targets",
# describes them. `make help` prints each target's ## comment.
#
# Keep to what GNU make 3.81 understands: it's the one macOS ships.

.DEFAULT_GOAL := help
.PHONY: help up down test lint db-reset logs-importer

help: ## List the targets
	@awk -F ':.*## ' '/^[a-z-]+:.*## / { printf "  make %-14s %s\n", $$1, $$2 }' Makefile

# The check is on the same line as Compose, or `make -i` would carry on past it.
up: ## Build the images and start the stack, in the background
	scripts/check-compose-owner.sh && docker compose up -d --build

down: ## Stop the stack, and keep its data
	scripts/check-compose-owner.sh && docker compose down

test: ## Run the app's tests
	cd app && npm test

lint: ## Lint the app
	cd app && npm run lint

db-reset: ## Rebuild the Finances_Test database, with fresh dates
	cd app && node scripts/reset-test-db.mjs

logs-importer: ## Follow the importer's log
	docker compose logs -f importer
