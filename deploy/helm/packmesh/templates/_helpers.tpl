{{- define "packmesh.selector" -}}
app.kubernetes.io/name: packmesh
app.kubernetes.io/instance: {{ .Release.Name }}
{{- end }}

{{- define "packmesh.image" -}}
{{ required "set image.repository" .Values.image.repository }}:{{ required "set image.tag" .Values.image.tag }}
{{- end }}

{{- define "packmesh.database" -}}
- name: DATABASE_URL
  valueFrom:
    secretKeyRef:
      name: {{ required "set existingSecret" .Values.existingSecret | quote }}
      key: DATABASE_URL
{{- end }}

{{- define "packmesh.container" -}}
image: {{ include "packmesh.image" . | quote }}
imagePullPolicy: {{ .Values.image.pullPolicy }}
securityContext:
  allowPrivilegeEscalation: false
  readOnlyRootFilesystem: true
  capabilities:
    drop: ["ALL"]
resources: {{- toYaml .Values.resources | nindent 2 }}
{{- end }}
