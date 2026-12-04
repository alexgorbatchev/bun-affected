set dotenv-load := false
set positional-arguments

default:
    @just --list

# Install the locked development dependencies
setup:
    bun install --frozen-lockfile

# Run the CLI from source
run *args:
    bun src/cli.ts "$@"

run-ai *args:
    AGENT=1 bun src/cli.ts "$@"

fmt:
    just --fmt
    bun run oxfmt .

fmt-check:
    just --fmt --check
    bun run oxfmt --check .

lint:
    bun run oxlint --deny-warnings .

fix: fmt
    bun run typescript-ai-policy fix-semantic src

typecheck:
    bun run tsc --noEmit

unused:
    bun run --bun ts-unused check tsconfig.json

test:
    bun test --coverage --timeout 30000

# Run only the tests this change affects, chosen by the tool itself
test-affected base="":
    bun src/cli.ts run ${1:+--base "$1"} -- --timeout 30000

# Validate source without applying fixes
check: fmt-check lint typecheck unused test

# Remove reinstallable dependencies and generated outputs
clean:
    git --literal-pathspecs clean -fdX -- node_modules/
