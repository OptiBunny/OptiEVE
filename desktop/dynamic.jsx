// The desktop bundle contains all workspaces. Resolve their module factories
// once before mounting, without suspending the first visit to every panel.
const preparations = [];
export default function dynamic(load, {loading: Loading}) {
  let Component;
  preparations.push(load().then(module => { Component = module.default; }, () => {}));
  return function Workspace(props) {
    return Component ? <Component {...props}/> : <Loading error={new Error('Workspace unavailable')}/>;
  };
}

export function prepareWorkspaces() {
  return Promise.all(preparations);
}
