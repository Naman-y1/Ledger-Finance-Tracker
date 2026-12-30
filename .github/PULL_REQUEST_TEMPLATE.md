### Summary
Briefly describe what this PR changes and why.

### Checklist
- [ ] `npm run typecheck` passes with 0 errors
- [ ] `npm test` passes (including tests for any new calculations or user-isolation boundaries)
- [ ] `npm run build` succeeds
- [ ] All monetary calculations use integer minor units (no floats)
- [ ] All new database queries derive `user_id` strictly from the session and check ownership on referenced IDs
