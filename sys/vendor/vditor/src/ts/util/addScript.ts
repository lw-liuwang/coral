const scriptLoads = new Map<string, Promise<void>>();

export const addScript = (path: string, id: string) => {
    const url = new URL(path, window.location.href);
    if (url.origin !== window.location.origin) {
        return Promise.reject(new Error(`External editor script is not allowed: ${url.origin}`));
    }
    const pending = scriptLoads.get(id);
    if (pending) {
        return pending;
    }
    if (document.getElementById(id)) {
        return Promise.resolve();
    }
    const loading = new Promise<void>((resolve, reject) => {
        const scriptElement = document.createElement("script");
        scriptElement.id = id;
        scriptElement.src = url.href;
        scriptElement.async = true;
        scriptElement.onload = () => resolve();
        scriptElement.onerror = () => {
            scriptElement.remove();
            scriptLoads.delete(id);
            reject(new Error(`Failed to load editor script: ${url.pathname}`));
        };
        document.head.appendChild(scriptElement);
    });
    scriptLoads.set(id, loading);
    return loading;
};
