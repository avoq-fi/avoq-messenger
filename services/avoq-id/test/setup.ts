// Imported first by every test file: ESM hoists imports, so env must be set in a module that loads before src/.
process.env.AVOQ_ID_DB = ":memory:";
process.env.AVOQ_ID_DATA_DIR = `${process.cwd()}/.test-data`;
process.env.AVOQ_ID_DEV = "1";
