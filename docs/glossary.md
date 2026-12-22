# Glossary

The words these docs use, and what each means here.

| Word            | Means                                                                                                                                                                                                                    |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Spec            | A product's OpenAPI document, pinned in `specs/`                                                                                                                                                                         |
| Overlay         | What the spec can't say: names, columns, prompts, secrets, business objects. One file per product, and its content files.                                                                                                |
| Lookup          | Where an id brand's names are (`idLookups`): a list and its name field, so a command takes `example.com` where a DNS zone's id goes                                                                                      |
| IR              | The intermediate representation the generator writes from specs and overlay. Every front end reads only this.                                                                                                            |
| Resource        | What the API is organised around: a pull zone, a hostname, a script. Generated, never modelled by hand.                                                                                                                  |
| Command         | One API operation as `bunny <group> <words>` and as an MCP tool                                                                                                                                                          |
| Business object | What people reason about across several resources: an Edge Script with its hostnames and secrets, a site                                                                                                                 |
| Action          | Something a business object does (`status`, `create`, `enable`), mounted as a command and a tool                                                                                                                         |
| Handler         | The code an action or rule names in the IR, registered in `packages/domain`                                                                                                                                              |
| Invariant       | A rule an object always holds ("SSD only in DE"), written once in the overlay and checked everywhere                                                                                                                     |
| Settings group  | A `settings` entry: switches and values on one resource, spelled out as a business object by the generator                                                                                                               |
| Deploy block    | How `bunny deploy` manages an object: its `bunny.jsonc` section, keys, links and outputs                                                                                                                                 |
| Port            | An interface use cases reach the outside through (`Api`, `Files`, `Registry`, `Process`, `Git`, `Browser`, `Probe`, `Workspace`, `Sql`, `Web`, `LocalFile`, `Terminal`, `Remote`), with live, planning and test adapters |
| Needs           | What an action needs from the machine it runs on (`git`, `probe`), in the IR; an interface offers only what it can provide                                                                                               |
