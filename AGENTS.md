# Ideal Guacamole

Ideal Guacamole is a offline-first, calorie tracking progressive web
application.

## Coding Preferences

- **TypeScript:** Do not use `any`. All values should be typed.
- All functions should have doc comments (TSDoc).
- Strive for simple systems and software that feels obvious.
    - Simplicity means building things using well-understood, consistent
      patterns and structures and avoiding unnecessary complexity.
- Do not preserve complexity just because it already exists.
- Do not introduce machinery because it looks architecturally impressive.

## Pull requests

- Use a plain conventional title.
- Use conventional commits.
- Use plain simple language.
- End commit messages with all `Co-authored-by` lines together: no blank line
  between them, nothing after them. GitHub drops the credit of any line outside
  the last paragraph.
- Make sure to state the human-readable name of the model.

## Migrations

- Avoid building migration logic into the code. This application is used only by
  me so any schema changes can be done in-place.
- Currently the application is not deployed so there is no risk to breaking
  users.
