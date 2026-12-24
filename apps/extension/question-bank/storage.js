const STORE = "banks";
let connection;

function openDatabase() {
  if (!connection) {
    connection = new Promise((resolve, reject) => {
      const request = indexedDB.open("question-bank", 1);
      request.onupgradeneeded = () => {
        if (!request.result.objectStoreNames.contains(STORE)) {
          request.result.createObjectStore(STORE, { keyPath: "id" });
        }
      };
      request.onsuccess = () => {
        const database = request.result;
        database.onversionchange = () => {
          database.close();
          connection = undefined;
        };
        database.onclose = () => {
          connection = undefined;
        };
        resolve(database);
      };
      request.onerror = () => reject(request.error);
    }).catch(error => {
      connection = undefined;
      throw error;
    });
  }
  return connection;
}

export async function readBanks() {
  const database = await openDatabase();
  return new Promise((resolve, reject) => {
    const request = database.transaction(STORE).objectStore(STORE).getAll();
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export async function addBank(bank) {
  const database = await openDatabase();
  return new Promise((resolve, reject) => {
    const transaction = database.transaction(STORE, "readwrite");
    // add() 以指纹为主键，两个标签页同时保存也不会覆盖原库。
    const request = transaction.objectStore(STORE).add(bank);
    transaction.oncomplete = () => resolve();
    transaction.onabort = () => reject(request.error || transaction.error);
  });
}

export async function putBank(bank) {
  const database = await openDatabase();
  return new Promise((resolve, reject) => {
    const transaction = database.transaction(STORE, "readwrite");
    const request = transaction.objectStore(STORE).put(bank);
    transaction.oncomplete = () => resolve();
    transaction.onabort = () => reject(request.error || transaction.error);
  });
}

export async function deleteBank(id) {
  const database = await openDatabase();
  return new Promise((resolve, reject) => {
    const transaction = database.transaction(STORE, "readwrite");
    const request = transaction.objectStore(STORE).delete(id);
    transaction.oncomplete = () => resolve();
    transaction.onabort = () => reject(request.error || transaction.error);
  });
}
