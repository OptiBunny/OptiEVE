'use client';
import { useEffect, useRef, useState } from 'react';

// Each accepted response owns its clock. A callback can outlive its rendered
// controls during a selection change, even before React commits the next view.
export default function useAnalyticsRead<T>() {
  const [response, setResponse] = useState<{ value: T | null } | null>(null);
  const [pending, setPending] = useState<AbortController | null>(null);
  const busy = pending !== null;
  const accepted = useRef<typeof response>(null);
  const request = useRef<{ controller: AbortController; pending: boolean } | null>(null);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      request.current?.controller.abort();
      request.current = null;
    };
  }, []);

  // An empty selection and a failed batch both have no rows. Give each
  // its own identity so only its currently rendered controls can retry.
  function accept(value: T | null) {
    const next = { value };
    accepted.current = next;
    setResponse(next);
  }
  function clear() {
    accept(null);
    request.current?.controller.abort();
    request.current = null;
    setPending(null);
  }
  function canStart() {
    return mounted.current && accepted.current === response && !busy && !request.current?.pending;
  }
  function canRefresh() {
    return response?.value != null && canStart();
  }
  function begin(refresh: boolean, reset: () => void) {
    // Validate before a manual read clears the response. A retained button
    // from a previous pilot must never cancel the new pilot's request.
    if (refresh ? !canRefresh() : !canStart()) return null;
    if (!refresh) reset();
    request.current?.controller.abort();
    const controller = new AbortController();
    request.current = { controller, pending: true };
    setPending(controller);
    return controller;
  }
  function owns(controller: AbortController) {
    return request.current?.controller === controller && !controller.signal.aborted;
  }
  function publish(controller: AbortController, value: T | null) {
    if (!owns(controller)) return false;
    accept(value);
    return true;
  }
  function finish(controller: AbortController) {
    if (request.current?.controller !== controller) return false;
    request.current.pending = false;
    setPending(null);
    return true;
  }
  function cancelPending(reset: () => void) {
    // A rendered Cancel belongs to one read, even when the next one has
    // the same pilot and selection. Check before resetting panel state.
    if (mounted.current && pending && request.current?.controller === pending && request.current.pending) reset();
  }
  function cancel() {
    // Suspending a tab cancels the read, leaving the last accepted page
    // available for a single catch-up when the tab resumes.
    if (request.current?.pending) request.current.controller.abort();
  }
  return { result: response?.value ?? null, busy, clear, begin, canStart, canRefresh, owns, publish, finish, cancelPending, cancel };
}
