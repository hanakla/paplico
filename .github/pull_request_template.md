## Summary

-

## Reason

(If this is not new feature or delete feature, delete this section)

### Cause

(If this is not a bug fix, delete this section)

### Changes

-

### Verification

1.
2.

#### Screenshots

(Attach screenshots / mp4 video if applicable)

## Deploy on release

(Check what this PR needs when it reaches `main`. Delete the lines that do not apply.)

- [ ] Supabase: run the "Supabase Deploy" workflow for `prod` (`pkgs/web/supabase/` changed)
- [ ] Terraform: run `terraform apply` in `infra/terraform` (a new secret or environment variable is needed)
- [ ] Collab server: check that the "Deploy collab server" workflow passed on `main` (`pkgs/partyserver-collab-server/` changed)
- [ ] Nothing to deploy

## Checklist

- [ ] Ran `yarn lint:fix`
- [ ] Ran relevant tests
- [ ] (other things)
