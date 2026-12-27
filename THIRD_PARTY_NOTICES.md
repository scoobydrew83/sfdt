# Third-Party Notices

SFDT includes code derived from the following third-party software.

SFDT's own code is licensed under Apache-2.0 (see `LICENSE`). Each notice below
applies to the portions derived from the project it names.

## SF Flow Utility Toolkit

- **Project:** SF Flow Utility Toolkit
- **URL:** https://github.com/ThisIsMarkJones/SF-Flow-Utility-Toolkit
- **Author:** Mark Jones
- **License:** MIT

### Derived SFDT files

`@sfdt/flow-core` (`packages/flow-core/src/`):

- `api-name-defaults.ts`
- `api-name.ts`
- `default-prompts.ts`
- `metadata-cleaner.ts`
- `normalize.ts`
- `prompts.ts`
- `rules.ts`
- `scheduled-calc.ts`
- `scorer.ts`

Browser extension (`extension/`):

- `lib/context-detector.ts`
- `features/ai-assistant.ts`
- `features/api-name-generator.ts`
- `features/canvas-search.ts`
- `features/comparison-exporter.ts`
- `features/flow-health-check.ts`
- `features/flow-list-search.ts`
- `features/flow-version-manager.ts`
- `features/missing-description-flags.ts`
- `features/scheduled-flow-explorer.ts`
- `features/setup-tabs.ts`
- `features/trigger-conflicts.ts`

### License

```
MIT License

Copyright (c) 2026 Mark Jones

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## Salesforce Source Deploy Retrieve

- **Project:** @salesforce/source-deploy-retrieve
- **URL:** https://github.com/forcedotcom/source-deploy-retrieve
- **Author:** Salesforce, Inc.
- **License:** Apache-2.0

SFDT also uses this library unmodified as a dependency of the CLI. The entry
here covers the lines of SFDT's own code that were written after its source.

### Derived SFDT files

CLI (`src/lib/`):

- `metadata-registry.js`: `manifestEntry()` follows the manifest naming rules
  of `ComponentSet.getObject` and `constructFullName` in
  `src/collections/componentSet.ts` (a folder's own metadata file is listed
  under the type the folder holds, three folder types get a trailing slash, a
  child that cannot be named on its own is listed through its parent).

### License

The upstream notice, as it stands at the top of the source file:

```
Copyright 2026, Salesforce, Inc.

Licensed under the Apache License, Version 2.0 (the "License");
you may not use this file except in compliance with the License.
You may obtain a copy of the License at

    http://www.apache.org/licenses/LICENSE-2.0

Unless required by applicable law or agreed to in writing, software
distributed under the License is distributed on an "AS IS" BASIS,
WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
See the License for the specific language governing permissions and
limitations under the License.
```

The full text of the Apache License, Version 2.0 is the `LICENSE` file at the
root of this repository.

## Salesforce Code Analyzer Flow engine

- **Project:** Salesforce Code Analyzer, Flow engine (`@salesforce/code-analyzer-flow-engine`, version 0.42.0 studied)
- **URL:** https://github.com/forcedotcom/code-analyzer-core
- **Author:** Salesforce.com, Inc.
- **License:** BSD-3-Clause

### Derived SFDT files

`@sfdt/flow-core` (`packages/flow-core/src/`):

- `rules-parity.ts` (rule semantics of UnusedResource, UnreachableElement,
  MissingNextValueConnector, TriggerCallout and TriggerWaitEvent, rewritten for
  Tooling API Flow metadata)

### License

```
BSD 3-Clause License

Copyright (c) 2024, Salesforce.com, Inc.
All rights reserved.

Redistribution and use in source and binary forms, with or without modification, are permitted provided that the following conditions are met:

* Redistributions of source code must retain the above copyright notice, this list of conditions and the following disclaimer.

* Redistributions in binary form must reproduce the above copyright notice, this list of conditions and the following disclaimer in the documentation and/or other materials provided with the distribution.

* Neither the name of Salesforce.com nor the names of its contributors may be used to endorse or promote products derived from this software without specific prior written permission.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS" AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT HOLDER OR CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
```
