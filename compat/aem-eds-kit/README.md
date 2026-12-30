# aem-eds-kit is now edsx-kit

This package holds no code of its own. It installs [edsx-kit](https://www.npmjs.com/package/edsx-kit) and runs its `eds` command, so projects and CI files that name `aem-eds-kit` keep working.

To move over:

```bash
npm uninstall -g aem-eds-kit
npm install -g edsx-kit
```

`.edsrc.json`, the `EDS_*` variables and your project's files stay as they are.

EDSX Kit is for use with Adobe® Experience Manager software. An independent project, not affiliated with, endorsed or sponsored by Adobe. Adobe is either a registered trademark or a trademark of Adobe in the United States and/or other countries.
